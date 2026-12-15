import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {db} from '../config/db.js';
import {transaction,audit,notify} from './audit.service.js';
import {createPlan} from './billing.service.js';
import {subscriptionAccess,enforceLimit} from './saasBilling.service.js';
import {billingToday} from './billingDates.js';
import {setting,check} from './memberCsv.js';
import {clean,scope,review,permitted} from './importReview.js';

const hours=setting('HOURS',2), days=setting('REVERSAL_DAYS',7), batchSize=setting('BATCH',250);
const log=(c,j,event,details={})=>audit(c,{scope:'gym',id:j.actor},'member_import.'+event,j.gym_id,j.id,details);
export async function stage(c,g,a,input){
  const ctx=await scope(c,g,a,'create');
  const data=clean(input);
  const {records,summary,branches}=await review(c,g,ctx,data);
  let id=null;
  if(summary.ready){
    summary.filename=typeof input.filename==='string'?input.filename.replace(/[\\/\x00-\x1f]/g,'').slice(0,150):'members.csv';
    id=randomUUID();
    const payload={data,records};
    await c.query(`INSERT INTO member_imports(id,gym_id,actor,branches,summary,payload,expires)
      VALUES($1,$2,$3,$4,$5,$6,now()+$7*interval '1 hour')`,[id,g,a,JSON.stringify(branches),summary,payload,hours]);
    await log(c,{id,actor:a,gym_id:g},'reviewed',{total:summary.total});
  }
  return {id,records,summary};
}
export async function findJob(c,g,a,id,permission='read',brief=false){
  const ctx=await scope(c,g,a,permission);
  const projection=brief?"i.id,i.branches,i.actor,i.created_at,i.finished_at,i.summary,i.state,CASE WHEN i.state='failed' THEN i.report END AS report":'i.*';
  const {rows:[j]}=await c.query(`SELECT ${projection},p.processed,expires>now() AS valid FROM member_imports i
    LEFT JOIN member_import_progress p USING(id) WHERE gym_id=$1 AND i.id=$2 ${permission==='read'?'':'FOR NO KEY UPDATE OF i'}`,[g,id]);
  check(j&&permitted(ctx,j.branches),'Import unavailable.');
  return j;
}
export async function enqueue(c,g,a,id){
  const j=await findJob(c,g,a,id,'confirm');
  check(j.actor===a&&j.valid,'Review this file again.');
  if(j.state!=='review')return {id,state:j.state};
  await c.query("UPDATE member_imports SET state='queued' WHERE id=$1",[id]);
  await c.query('INSERT INTO member_import_progress(id) VALUES($1)',[id]);
  await log(c,j,'confirmed');
  return {id,state:'queued'};
}

// Record the versions of related rows as well as the account. Reversal never deletes a user.
const related=['memberships','member_contact_details','member_emergency_contacts','member_profile','member_health_records','member_dietary_info','member_physique_lifestyle','attendance','class_bookings','invoices','gym_auth_sessions','billing_plan_requests','access_credentials','access_assignments'];
async function versions(c,g,ids,lock=false){
  if(lock){
    await c.query('SELECT id FROM users WHERE gym_id=$1 AND id=ANY($2::int[]) ORDER BY id FOR UPDATE',[g,ids]);
    for(const table of related)await c.query(`SELECT 1 FROM ${table} WHERE gym_id=$1 AND user_id=ANY($2::int[]) FOR UPDATE`,[g,ids]);
  }
  const {rows}=await c.query(`SELECT u.id,u.xmin::text AS version,
    ${related.map(t=>`(SELECT string_agg(x.xmin::text,',' ORDER BY x.ctid) FROM ${t} x WHERE x.user_id=u.id AND x.gym_id=u.gym_id) AS ${t}`).join(',')}
    FROM users u WHERE u.gym_id=$1 AND u.id=ANY($2::int[]) AND role='member'`,[g,ids]);
  return new Map(rows.map(row=>[row.id,row]));
}
async function batch(c,g,records,changes){
  const fresh=records.filter(r=>r.kind==='create');
  const today=billingToday();
  const values=fresh.map(r=>({...r.v,branch:r.branch,plan:r.plan?.id||null,joindate:r.v.joindate||r.v.start_date||today}));
  if(fresh.length){
    const {rows}=await c.query(`WITH source AS (
      SELECT * FROM jsonb_to_recordset($2) AS v(firstname text,lastname text,email text,phone text,external_member_ref text,
      joindate date,tier text,status text,branch int,plan int,start_date date,end_date date,gender text,birthdate date,
      street_address text,city text,province text,postal_code text,alt_phone text,whatsapp_number text,notes text,ecname text,relationship text,ephone text)
    ), added AS (
      INSERT INTO users(gym_id,firstname,lastname,email,phone,external_member_ref,joindate,tier,status,is_active,home_branch_id,role)
      SELECT $1,firstname,lastname,email,phone,external_member_ref,joindate,coalesce(tier,'Bronze'),status,status='active',branch,'member' FROM source
      RETURNING id,email
    ), contacts AS (
      INSERT INTO member_contact_details(gym_id,user_id,gender,birthdate,street_address,city,province,postal_code,alt_phone,whatsapp_number,notes)
      SELECT $1,id,gender,birthdate,street_address,city,province,postal_code,alt_phone,whatsapp_number,notes FROM added JOIN source USING(email)
    ), emergency AS (
      INSERT INTO member_emergency_contacts(gym_id,user_id,ecname,relationship,phone)
      SELECT $1,id,ecname,relationship,ephone FROM added JOIN source USING(email) WHERE coalesce(ecname,relationship,ephone) IS NOT NULL
    ), assigned AS (
      INSERT INTO memberships(gym_id,user_id,plan_id,start_date,end_date,status,auto_invoice,next_bill_on)
      SELECT $1,id,plan,start_date,end_date,status,false,NULL FROM added JOIN source USING(email) WHERE plan IS NOT NULL RETURNING id,user_id
    ) SELECT added.*,assigned.id AS membership FROM added LEFT JOIN assigned ON assigned.user_id=added.id`,[g,JSON.stringify(values)]);
    const byEmail=new Map(rows.map(u=>[u.email,u]));
    const cards=[];
    for(const r of fresh){
      const {id,membership}=byEmail.get(r.v.email);
      if(r.cardHash)cards.push({id,branch:r.branch,hash:r.cardHash,masked:r.v.access_card});
      changes.push({id,membership,number:r.number,active:r.v.status==='active'});
    }
    if(cards.length)await c.query(`INSERT INTO access_credentials(gym_id,user_id,branch_id,kind,namespace,digest,masked,state)
      SELECT $1,id,branch,'card','local',hash,masked,'pending' FROM jsonb_to_recordset($2) AS v(id int,branch int,hash text,masked text)`,[g,JSON.stringify(cards)]);
  }
  for(const r of records.filter(x=>x.kind==='update')){
    const {rows:[old]}=await c.query('SELECT phone FROM users WHERE gym_id=$1 AND id=$2 AND xmin::text=$3 FOR UPDATE',[g,r.match,r.version]);
    check(old,'A duplicate changed. Review again.');
    await c.query('UPDATE users SET phone=$3,updated_at=now() WHERE gym_id=$1 AND id=$2',[g,r.match,r.v.phone]);
    changes.push({id:r.match,number:r.number,old:old.phone});
  }
}
async function execute(c,j){
  const {gym_id:g,actor:a,payload,id}=j;
  await c.query('SELECT id FROM gyms WHERE id=$1 FOR UPDATE',[g]);
  await c.query('SELECT gym_id FROM gym_subscriptions WHERE gym_id=$1 FOR SHARE',[g]);
  const ctx=await scope(c,g,a,'confirm');
  const {records,summary}=await review(c,g,ctx,payload.data);
  check(summary.ready&&isDeepStrictEqual(JSON.parse(JSON.stringify(records)),payload.records),'Validation changed. Review the file again.');
  summary.filename=j.summary.filename;
  await enforceLimit(c,g,'members',summary.additional);
  const plans=new Map(),changes=[];
  const selected=records.filter(r=>['create','update'].includes(r.kind));
  for(const r of selected)r.cardHash=payload.data.rows[r.number-2].cardHash;
  for(const r of selected)if(r.plan&&!r.plan.id){
    const name=r.plan.name;
    if(!plans.has(name))plans.set(name,await createPlan(g,r.plan,c));
    r.plan=plans.get(name);
  }
  summary.plans=plans.size;
  for(let i=0;i<selected.length;i+=batchSize){
    await batch(c,g,selected.slice(i,i+batchSize),changes);
    await db.query('UPDATE member_import_progress SET processed=$2 WHERE id=$1',[id,changes.length]);
  }
  const after=await versions(c,g,changes.map(x=>x.id));
  for(const change of changes)change.after=after.get(change.id);
  const access=await subscriptionAccess(g,c);
  check(access.allowed,'Subscription changed. Review again.');
  await enforceLimit(c,g,'members',0);
  const ids=new Map(changes.map(x=>[x.number,x.id]));
  const report=records.map(r=>[r.number,r.kind,[...r.errors,...r.warnings].join(' '),ids.get(r.number)||'',r.v.email||'']);
  await c.query(`UPDATE member_imports SET state='completed',summary=$2,payload=NULL,changes=$3,report=$4,finished_at=now(),
    expires=now()+$5*interval '1 day' WHERE id=$1`,[id,summary,{changes,plans:[...plans.values()].map(p=>p.id)},JSON.stringify(report),days]);
  const {filename,...counts}=summary;
  await log(c,j,'completed',counts);
}
export async function runImport(){
  return transaction(async c=>{
    const {rows:[j]}=await c.query("SELECT * FROM member_imports WHERE state='queued' AND expires>now() ORDER BY created_at LIMIT 1 FOR NO KEY UPDATE SKIP LOCKED");
    if(!j)return false;
    await c.query('SAVEPOINT before_import');
    try{await execute(c,j);}
    catch(e){
      await c.query('ROLLBACK TO SAVEPOINT before_import');
      const message=e.importError?e.message:'Import rolled back. Check mappings and retry.';
      if(!e.importError)console.error('Member import failed',j.id,e.code||e.name);
      // Keep only mapped input until the original staging deadline for a corrected retry.
      await c.query("UPDATE member_imports SET state='failed',payload=payload-'records',finished_at=now(),report=$2 WHERE id=$1",[j.id,JSON.stringify([['','failed',message]])]);
      await log(c,j,'failed');
    }
    return true;
  });
}
export async function deliver(){
  return transaction(async c=>{
    const {rows:[j]}=await c.query(`SELECT * FROM member_imports WHERE state='completed' AND changes IS NOT NULL AND
      (summary->>'welcome')::int>0 AND NOT summary?'sent' LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if(!j)return;
    for(const x of j.changes.changes)if(x.active)await notify(c,{gymId:j.gym_id,userId:x.id,audience:'member',kind:'import_welcome',
      key:'import:'+j.id+':'+x.id,message:'Welcome to your gym on Fitnexis. Review your membership details in your portal.'});
    await c.query(`UPDATE member_imports SET summary=summary||'{"sent":true}' WHERE id=$1`,[j.id]);
  });
}
async function assess(c,j,lock){
  check(j.valid&&j.state==='completed'&&j.changes,'Reversal unavailable.');
  const changes=j.changes.changes;
  const current=await versions(c,j.gym_id,changes.map(x=>x.id),lock);
  const blocked=new Set(),impact={deactivate:0,restore:0,cancel:0,blocked:[]};
  for(const x of changes){
    if(!isDeepStrictEqual(current.get(x.id),x.after)){
      blocked.add(x.id);impact.blocked.push(x.number);
    }else if(x.old!==undefined)impact.restore++;
    else{impact.deactivate++;if(x.membership)impact.cancel++;}
  }
  return {blocked,impact};
}
export async function impact(c,g,a,id){
  const j=await findJob(c,g,a,id,'reverse');
  return (await assess(c,j,false)).impact;
}
export async function reverse(c,g,a,id,reason){
  check(typeof reason==='string'&&reason.trim()&&reason.length<=300,'Supply a short reversal reason.');
  const j=await findJob(c,g,a,id,'reverse');
  check(j.valid&&j.state==='completed'&&j.changes,'Reversal unavailable.');
  await c.query('SELECT id FROM gyms WHERE id=$1 FOR UPDATE',[g]);
  const changes=j.changes.changes;
  const {blocked}=await assess(c,j,true);
  let reversed=0;
  for(const x of changes){
    if(blocked.has(x.id)){
      j.report.push([x.number,'blocked','Member changed or subsequent activity recorded']);continue;
    }
    if(x.old!==undefined)await c.query('UPDATE users SET phone=$3,updated_at=now() WHERE gym_id=$1 AND id=$2',[g,x.id,x.old]);
    else{
      await c.query("UPDATE access_credentials SET state='revoked' WHERE gym_id=$1 AND user_id=$2 AND state IN ('pending','active','suspended')",[g,x.id]);
      await c.query("UPDATE users SET is_active=false,status='inactive',auth_version=auth_version+1,updated_at=now() WHERE gym_id=$1 AND id=$2",[g,x.id]);
      if(x.membership)await c.query("UPDATE memberships SET status='cancelled',auto_invoice=false,updated_at=now() WHERE gym_id=$1 AND id=$2",[g,x.membership]);
    }
    reversed++;j.report.push([x.number,'reversed',x.old!==undefined?'Phone restored':'Account deactivated']);
  }
  const state=reversed===changes.length?'reversed':'partial reversal';
  await c.query('UPDATE member_imports SET state=$2,changes=NULL,report=$3,summary=summary||$4::jsonb WHERE id=$1',[id,state,JSON.stringify(j.report),{reversed}]);
  await log(c,{...j,actor:a},'reversed',{reason,reversed,blocked:changes.length-reversed});
  return {state,reversed};
}
export async function cleanup(){
  await db.query(`UPDATE member_imports SET payload=NULL,report=NULL,changes=NULL,summary=summary-'filename',state=CASE WHEN state IN ('review','queued') THEN 'expired' ELSE state END
    WHERE expires<=now() AND (payload IS NOT NULL OR changes IS NOT NULL OR report IS NOT NULL)`);
}
export function startImports(){
  let running=false,last=0;
  setInterval(async()=>{
    if(running)return;
    running=true;
    try{
      if(Date.now()-last>60000){await cleanup();last=Date.now();}
      await runImport();await deliver();
    }catch(e){console.error('Import worker unavailable',e.code||e.name);}
    finally{running=false;}
  },3000).unref();
}
