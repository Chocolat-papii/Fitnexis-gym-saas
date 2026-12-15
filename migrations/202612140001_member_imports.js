export async function up(k){
  await k.schema.alterTable('users',t=>{
    t.integer('home_branch_id');
    t.foreign(['home_branch_id','gym_id']).references(['id','gym_id']).inTable('gym_branches');
    t.string('external_member_ref',100);
    t.unique(['gym_id','external_member_ref']);
  });
  await k.schema.createTable('member_imports',t=>{
    t.uuid('id').primary();
    t.uuid('gym_id').notNullable().references('gyms.id').onDelete('CASCADE');
    t.integer('actor').notNullable();
    t.string('state').notNullable().defaultTo('review');
    t.jsonb('branches').notNullable();
    t.jsonb('summary').notNullable();
    t.jsonb('payload');
    t.jsonb('changes');
    t.jsonb('report');
    t.timestamp('created_at').defaultTo(k.fn.now());
    t.timestamp('finished_at');
    t.timestamp('expires').notNullable();
    t.index(['gym_id','created_at']);
    t.index(['state','expires']);
  });
  await k.schema.createTable('member_import_progress',t=>{
    t.uuid('id').primary().references('member_imports.id').onDelete('CASCADE');
    t.integer('processed').defaultTo(0);
  });
  // Import data is server-only, including on databases exposing the public schema.
  const {rows:roles}=await k.raw("SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated')");
  for(const name of ['member_imports','member_import_progress']){
    await k.raw('ALTER TABLE public.?? ENABLE ROW LEVEL SECURITY',[name]);
    await k.raw('REVOKE ALL ON TABLE public.?? FROM PUBLIC',[name]);
    for(const {rolname} of roles)await k.raw('REVOKE ALL ON TABLE public.?? FROM ??',[name,rolname]);
  }
}
export async function down(k){
  await k.schema.dropTable('member_import_progress');
  await k.schema.dropTable('member_imports');
  await k.schema.alterTable('users',t=>t.dropColumns('external_member_ref','home_branch_id'));
}
