import {expect,feature,idOf,requireRight,siteRules} from './accessPolicy.js';
import {billingToday} from './billingDates.js';
import {csv} from './memberCsv.js';

const zone="AT TIME ZONE 'Africa/Johannesburg'";
function range(ctx,input){
  const start=input.from||billingToday(),end=input.to||billingToday();
  for(const date of [start,end])expect(/^\d{4}-\d\d-\d\d$/.test(date)&&Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date,'Check reporting dates');
  expect(start<=end&&Date.parse(end)-Date.parse(start)<=365*86400000,'Select up to one year');
  const all=input.all===true;
  if(all){feature(ctx,'access_integrations');requireRight(ctx,'access.consolidate');}
  return [ctx.g,ctx.b,all,start,end,input.user_id?idOf(input.user_id):null];
}
const scope=`gym_id=$1 AND ($3::boolean OR branch_id IS NOT DISTINCT FROM $2::int) AND ($6::int IS NULL OR user_id=$6)`;
const begin=`($4::date::timestamp ${zone})`,finish=`(($5::date+1)::timestamp ${zone})`;
const visits=`${scope} AND check_in_time>=${begin} AND check_in_time<${finish}`;
const events=`${scope} AND received_at>=${begin} AND received_at<${finish}`;
export async function live(c,ctx){
  feature(ctx);
  const r=await siteRules(c,ctx);
  const {rows:[data]}=await c.query(`WITH current AS (
    SELECT now() AS measured,(date_trunc('day',now() ${zone}) ${zone}) AS midnight)
    SELECT measured,
      count(*) FILTER(WHERE visit_state='open')::int AS inside,
      count(*) FILTER(WHERE visit_state='open' AND check_in_time<measured-$3*interval '1 hour')::int AS stale,
      count(*) FILTER(WHERE check_in_time>=midnight)::int AS entries,
      count(DISTINCT user_id) FILTER(WHERE check_in_time>=midnight)::int AS visitors,
      count(*) FILTER(WHERE check_out_time>=midnight)::int AS exits,
      round(avg(extract(epoch FROM check_out_time-check_in_time)/60) FILTER(WHERE visit_state='completed' AND check_out_time>=midnight),1) AS minutes,
      (SELECT count(*)::int FROM access_events e WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2
        AND received_at>=midnight AND code IN ('REVIEW_REQUIRED','NO_OPEN_VISIT','OPEN_AT_OTHER_BRANCH','EXTERNAL_ENTRY_FLAGGED')
        AND NOT EXISTS(SELECT FROM access_events r WHERE r.gym_id=e.gym_id AND r.details->>'resolves'=e.id::text)) AS unresolved,
      (SELECT count(*)::int FROM access_events WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2
        AND received_at>=midnight AND NOT granted AND action IN ('entry','authorize') AND code NOT IN ('REVIEW_REQUIRED','DUPLICATE_ENTRY','EXTERNAL_ENTRY_FLAGGED')) AS denied,
      (SELECT max(received_at) FROM access_events WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2) AS last_event
    FROM current LEFT JOIN attendance ON gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2
      AND visit_state NOT IN ('void','legacy') AND (visit_state='open' OR check_in_time>=midnight OR check_out_time>=midnight)
    GROUP BY measured,midnight`,[ctx.g,ctx.b,r.stale]);
  const percent=r.capacity?Math.round(100*data.inside/r.capacity):null;
  const level=percent===null?'Capacity unset':percent>=100?'At capacity':percent>=r.critical?'Near capacity':percent>=r.warn?'Busy':'Normal';
  const {rows:recent}=await c.query(`SELECT received_at,user_id,action,code,source FROM access_events
    WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2 ORDER BY received_at DESC LIMIT 8`,[ctx.g,ctx.b]);
  const {rows:open}=await c.query(`SELECT user_id,check_in_time,entry_source,check_in_time<now()-$3*interval '1 hour' AS stale
    FROM attendance WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2 AND visit_state='open'
    ORDER BY check_in_time LIMIT 25`,[ctx.g,ctx.b,r.stale]);
  return {...data,capacity:r.capacity,percent,level,recent,open};
}
export async function history(c,ctx,input,download=false){
  if(download)requireRight(ctx,'access.export');
  const args=range(ctx,input),isEvent=input.kind==='events';
  const condition=isEvent?events:visits;
  const table=isEvent?'access_events':'attendance',order=isEvent?'received_at':'check_in_time';
  const fields=isEvent?'id,branch_id,user_id,received_at,occurred_at,action,source,code,actor,device_id,attendance_id':
    'id,branch_id,user_id,check_in_time,check_out_time,visit_state,entry_source,exit_source,created_by';
  const filter=input.filter||'';
  expect(typeof filter==='string'&&filter.length<=50);
  const extra=isEvent?"($7='' OR code=$7 OR source=$7 OR ($7='denied' AND NOT granted AND action IN ('authorize','entry') AND code NOT IN ('REVIEW_REQUIRED','DUPLICATE_ENTRY','EXTERNAL_ENTRY_FLAGGED')))":"($7='' OR visit_state=$7 OR entry_source=$7)";
  const offset=(idOf(input.page||1)-1)*50;
  const extraEvent=isEvent?`,EXISTS(SELECT FROM access_events r WHERE r.gym_id=access_events.gym_id AND r.details->>'resolves'=access_events.id::text) AS resolved`:'';
  const device=input.device||null;
  if(device)expect(isEvent&&typeof device==='string'&&/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(device),'Choose events and a valid device ID');
  const plan=input.plan_id?idOf(input.plan_id):null;
  const {rows}=await c.query(`SELECT ${fields}${isEvent&&ctx.role!=='gym_receptionist'?",details->>'reason' AS reason":''}${extraEvent}
    FROM ${table} WHERE ${condition} AND ${extra}
      AND ($9::int IS NULL OR $9=(SELECT m.plan_id FROM memberships m WHERE m.gym_id=$1 AND m.user_id=${table}.user_id ORDER BY m.id DESC LIMIT 1))
      ${isEvent?'AND ($10::uuid IS NULL OR device_id=$10)':''}
    ORDER BY ${order} DESC,id DESC LIMIT ${download?25001:50} OFFSET $8`,[...args,filter,download?0:offset,plan,...(isEvent?[device]:[])]);
  if(!download)return rows;
  expect(rows.length<=25000,'Narrow the date range to export at most 25,000 rows');
  return csv([Object.keys(rows[0]||Object.fromEntries(fields.split(',').map(k=>[k,1]))),...rows.map(row=>Object.values(row).map(v=>v instanceof Date?v.toISOString():v))]);
}
export async function analytics(c,ctx,input){
  requireRight(ctx,'access.report');feature(ctx);
  const args=range(ctx,input);
  const query=async sql=>(await c.query(sql,args)).rows;
  const base=`FROM attendance WHERE ${visits} AND visit_state<>'void'`;
  const [totals]=await query(`SELECT count(*) AS visits,count(DISTINCT user_id) AS visitors,
    count(*) FILTER(WHERE visit_state='completed') AS completed,
    count(*) FILTER(WHERE visit_state IN ('closed','legacy')) AS incomplete,
    round(avg(extract(epoch FROM check_out_time-check_in_time)/60) FILTER(WHERE visit_state='completed'),1) AS minutes,
    round((percentile_cont(0.5) WITHIN GROUP(ORDER BY extract(epoch FROM check_out_time-check_in_time)/60)
      FILTER(WHERE visit_state='completed'))::numeric,1) AS median ${base}`);
  const arrivals=await query(`SELECT extract(hour FROM check_in_time ${zone}) AS hour,count(*) AS arrivals ${base} GROUP BY 1 ORDER BY 2 DESC,1`);
  const days=await query(`SELECT (check_in_time ${zone})::date::text AS day,count(*) AS visits,count(DISTINCT user_id) AS visitors ${base} GROUP BY 1 ORDER BY 1 DESC`);
  const branches=await query(`SELECT branch_id,count(*) AS visits,count(DISTINCT user_id) AS visitors,
    round(avg(extract(epoch FROM check_out_time-check_in_time)/60) FILTER(WHERE visit_state='completed'),1) AS average_minutes
    ${base} GROUP BY 1 ORDER BY 2 DESC`);
  const methods=await query(`SELECT source,code,count(*) AS events,count(DISTINCT user_id) AS members FROM access_events WHERE ${events} GROUP BY 1,2 ORDER BY 3 DESC`);
  const denials=await query(`SELECT branch_id,device_id,code,count(*) AS attempts,count(DISTINCT user_id) AS members FROM access_events
    WHERE ${events} AND NOT granted AND action IN ('entry','authorize') AND code NOT IN ('REVIEW_REQUIRED','DUPLICATE_ENTRY','EXTERNAL_ENTRY_FLAGGED')
    GROUP BY 1,2,3 ORDER BY 4 DESC LIMIT 100`);
  const heat=await query(`SELECT extract(isodow FROM check_in_time ${zone})::int AS day,extract(hour FROM check_in_time ${zone})::int AS hour,
    count(*)::int AS arrivals ${base} GROUP BY 1,2`);
  const durations=await query(`SELECT CASE WHEN check_out_time-check_in_time<interval '10 minutes' THEN 'Under 10 min'
      WHEN check_out_time-check_in_time<interval '1 hour' THEN '10–59 min'
      WHEN check_out_time-check_in_time<interval '3 hours' THEN '1–3 h' ELSE '3 h or more' END AS duration,count(*) AS visits
    ${base} AND visit_state='completed' GROUP BY 1 ORDER BY min(check_out_time-check_in_time)`);
  const engagement=(await c.query(`WITH history AS (
    SELECT user_id,max(check_in_time) AS last_visit,
      count(*) FILTER(WHERE check_in_time>=now()-interval '7 days') AS days_7,
      count(*) FILTER(WHERE check_in_time>=now()-interval '30 days') AS days_30,
      count(*) FILTER(WHERE check_in_time>=now()-interval '90 days') AS days_90,
      count(*) FILTER(WHERE check_in_time>=now()-interval '60 days' AND check_in_time<now()-interval '30 days') AS prior_30
    FROM attendance WHERE gym_id=$1 AND ($3 OR branch_id IS NOT DISTINCT FROM $2) AND visit_state<>'void'
      AND ($4::int IS NULL OR user_id=$4) GROUP BY 1)
    SELECT u.id AS member,h.last_visit,extract(day FROM now()-h.last_visit) AS days_since,
      coalesce(h.days_7,0) AS days_7,coalesce(h.days_30,0) AS days_30,coalesce(h.days_90,0) AS days_90,coalesce(h.prior_30,0) AS prior_30
    FROM users u LEFT JOIN history h ON h.user_id=u.id WHERE u.gym_id=$1 AND u.role='member' AND ($4 IS NULL OR u.id=$4)
      AND ($3 OR u.home_branch_id IS NOT DISTINCT FROM $2 OR h.user_id IS NOT NULL OR ($5 AND u.home_branch_id IS NULL))
    ORDER BY last_visit NULLS FIRST,u.id LIMIT 50`,[ctx.g,ctx.b,args[2],args[5],ctx.single])).rows;
  // Sweep interval boundaries, including visits in progress at the range start.
  const [peak]=await query(`WITH intervals AS (
    SELECT greatest(check_in_time,${begin}) AS start_at,check_out_time AS end_at FROM attendance
    WHERE ${scope} AND visit_state IN ('open','completed','corrected') AND check_in_time<${finish}
      AND (check_out_time IS NULL OR check_out_time>${begin})),
    changes AS (SELECT start_at AS instant,1 AS delta FROM intervals UNION ALL
      SELECT end_at,-1 FROM intervals WHERE end_at<${finish}),
    levels AS (SELECT instant,sum(sum(delta)) OVER(ORDER BY instant) AS members FROM changes GROUP BY instant)
    SELECT * FROM levels ORDER BY members DESC,instant LIMIT 1`);
  return {totals,arrivals,peak,days,branches,methods,engagement,heat,durations,denials};
}
