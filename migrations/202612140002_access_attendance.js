const tables=['access_policies','access_assignments','access_credentials','access_devices','access_nonces','access_events'];
export async function up(k){
  // Pre-existing rows have no reliable exit or physical presence evidence.
  await k.raw(`
    ALTER TABLE attendance
      ADD COLUMN branch_id integer,
      ADD COLUMN visit_state text NOT NULL DEFAULT 'legacy',
      ADD COLUMN check_out_time timestamptz,
      ADD COLUMN entry_source text,
      ADD COLUMN exit_source text,
      ADD COLUMN updated_visit_at timestamptz,
      ADD FOREIGN KEY(branch_id,gym_id) REFERENCES gym_branches(id,gym_id),
      ADD CHECK (visit_state IN ('legacy','open','completed','closed','corrected','void')),
      ADD CHECK (check_out_time IS NULL OR check_out_time>=check_in_time),
      ADD CHECK (visit_state='void' OR (visit_state IN ('completed','corrected'))=(check_out_time IS NOT NULL));
    CREATE UNIQUE INDEX attendance_one_open ON attendance(gym_id,user_id) WHERE visit_state='open';
    CREATE INDEX attendance_by_branch ON attendance(gym_id,branch_id,check_in_time DESC);
    CREATE INDEX attendance_member_days ON attendance(gym_id,user_id,check_in_time DESC);
    CREATE TABLE access_policies(
      id serial PRIMARY KEY,gym_id uuid NOT NULL REFERENCES gyms ON DELETE CASCADE,
      branch_id int,plan_id int REFERENCES plans ON DELETE CASCADE,rules jsonb NOT NULL,
      FOREIGN KEY(branch_id,gym_id) REFERENCES gym_branches(id,gym_id));
    CREATE UNIQUE INDEX access_rule_scope ON access_policies(gym_id,coalesce(branch_id,0),coalesce(plan_id,0));
    CREATE TABLE access_assignments(
      gym_id uuid NOT NULL,branch_id int NOT NULL,user_id int NOT NULL,allowed boolean NOT NULL,
      PRIMARY KEY(gym_id,branch_id,user_id),
      FOREIGN KEY(user_id,gym_id) REFERENCES users(id,gym_id) ON DELETE CASCADE,
      FOREIGN KEY(branch_id,gym_id) REFERENCES gym_branches(id,gym_id) ON DELETE CASCADE);
    CREATE TABLE access_credentials(
      id serial PRIMARY KEY,gym_id uuid NOT NULL REFERENCES gyms ON DELETE CASCADE,user_id integer,branch_id integer,
      kind text NOT NULL CHECK(kind IN ('card','tag','external','member_qr','branch_qr')),
      namespace text NOT NULL,digest text NOT NULL,masked text,
      state text NOT NULL CHECK(state IN ('pending','active','suspended','revoked','lost','used','replaced')),
      created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz,last_used timestamptz,
      FOREIGN KEY(user_id,gym_id) REFERENCES users(id,gym_id) ON DELETE CASCADE,
      FOREIGN KEY(branch_id,gym_id) REFERENCES gym_branches(id,gym_id),
      UNIQUE(gym_id,namespace,digest));
    CREATE INDEX access_member_credentials ON access_credentials(gym_id,user_id);
    CREATE INDEX access_qr_expiry ON access_credentials(expires_at) WHERE expires_at IS NOT NULL;
    CREATE TABLE access_devices(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),gym_id uuid NOT NULL REFERENCES gyms ON DELETE CASCADE,branch_id int,
      name text NOT NULL,namespace text NOT NULL,direction text NOT NULL,mode text NOT NULL,
      state text NOT NULL DEFAULT 'active',secret text,last_seen timestamptz,created_by int NOT NULL,created_at timestamptz DEFAULT now(),
      FOREIGN KEY(branch_id,gym_id) REFERENCES gym_branches(id,gym_id));
    CREATE TABLE access_nonces(device_id uuid REFERENCES access_devices ON DELETE CASCADE,nonce text,received timestamptz DEFAULT now(),PRIMARY KEY(device_id,nonce));
    CREATE INDEX access_nonce_age ON access_nonces(received);
    CREATE TABLE access_events(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),gym_id uuid NOT NULL REFERENCES gyms ON DELETE CASCADE,branch_id int,user_id int,
      actor int,device_id uuid REFERENCES access_devices,external_id text,credential_id int,attendance_id int,
      source text NOT NULL,action text NOT NULL,code text NOT NULL,granted boolean NOT NULL,
      occurred_at timestamptz NOT NULL,received_at timestamptz NOT NULL DEFAULT clock_timestamp(),details jsonb NOT NULL DEFAULT '{}',
      FOREIGN KEY(branch_id,gym_id) REFERENCES gym_branches(id,gym_id),
      UNIQUE(device_id,external_id));
    CREATE INDEX access_event_history ON access_events(gym_id,branch_id,received_at DESC);
    CREATE INDEX access_event_member ON access_events(gym_id,user_id,received_at DESC);
    CREATE UNIQUE INDEX access_event_resolution ON access_events(gym_id,(details->>'resolves'));
  `);
  if(await k.schema.hasColumn('saas_plans','pricing_tier')){
    await k.raw(`UPDATE saas_plans SET features=features || '["smart_attendance"]'::jsonb WHERE pricing_tier IN (2,3,4);
      UPDATE saas_plans SET features=features || '["access_integrations"]'::jsonb WHERE pricing_tier=3;`);
  }
  const {rows}=await k.raw("SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated')");
  for(const name of tables){
    await k.raw('ALTER TABLE public.?? ENABLE ROW LEVEL SECURITY',[name]);
    await k.raw('REVOKE ALL ON public.?? FROM PUBLIC',[name]);
    for(const role of rows)await k.raw('REVOKE ALL ON public.?? FROM ??',[name,role.rolname]);
  }
}
export async function down(k){
  for(const name of [...tables].reverse())await k.schema.dropTable(name);
  await k.raw(`DROP INDEX attendance_member_days;
    ALTER TABLE attendance DROP COLUMN branch_id,DROP COLUMN visit_state,DROP COLUMN check_out_time,DROP COLUMN entry_source,DROP COLUMN exit_source,DROP COLUMN updated_visit_at;
    `);
  if(await k.schema.hasColumn('saas_plans','pricing_tier')){
    await k.raw("UPDATE saas_plans SET features=features-'smart_attendance'-'access_integrations' WHERE pricing_tier IN (2,3,4)");
  }
}
