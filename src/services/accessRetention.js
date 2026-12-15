import {db} from '../config/db.js';

// Only expire ephemeral credentials by default. Long-term retention is an operator decision.
export async function maintainAccess(client=db,days=Number(process.env.ACCESS_EVENT_DETAIL_DAYS)){
  await client.query("DELETE FROM access_nonces WHERE received<now()-interval '5 minutes'");
  await client.query("DELETE FROM access_credentials WHERE namespace='qr' AND expires_at<now()-interval '1 day'");
  if(!Number.isSafeInteger(days)||days<1)return;
  // Preserve device event IDs for idempotency and resolution links for aggregate reporting.
  await client.query(`WITH expiring AS (
    SELECT id FROM access_events WHERE received_at<now()-$1*interval '1 day'
      AND (user_id IS NOT NULL OR actor IS NOT NULL OR attendance_id IS NOT NULL OR credential_id IS NOT NULL OR details-'resolves'<>'{}'::jsonb)
    ORDER BY received_at LIMIT 5000 FOR UPDATE SKIP LOCKED)
    UPDATE access_events SET user_id=NULL,actor=NULL,attendance_id=NULL,credential_id=NULL,
      details=jsonb_strip_nulls(jsonb_build_object('resolves',details->>'resolves'))
    FROM expiring WHERE access_events.id=expiring.id`,[days]);
}
export function startAccessMaintenance(){
  let busy=false;
  async function clean(){
    if(busy)return;
    busy=true;
    try{await maintainAccess();}
    catch(e){console.error('Access maintenance failed',e.code||e.name);}
    finally{busy=false;}
  }
  setInterval(clean,15*60000).unref();
  void clean();
}
