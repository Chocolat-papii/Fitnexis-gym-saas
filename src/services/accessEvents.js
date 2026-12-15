import {randomUUID} from 'node:crypto';
import {audit} from './audit.service.js';
import {expect,evaluate,requireRight,subject,siteRules,idOf,feature} from './accessPolicy.js';
import {identify} from './accessCredentials.js';

export async function record(c,ctx,event){
  const id=randomUUID();
  await c.query(`INSERT INTO access_events(id,gym_id,branch_id,user_id,actor,device_id,external_id,credential_id,attendance_id,
      source,action,code,granted,occurred_at,details)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [id,ctx.g,ctx.b,event.user,ctx.device||ctx.role==='member'?null:ctx.actor,ctx.device,ctx.external,event.key,event.visit,
      event.source,event.action,event.code,event.granted,ctx.time||new Date(),event.details||{}]);
  return id;
}
export async function processAccess(c,ctx,data){
  const {g,b,actor,device}=ctx;
  const self=ctx.role==='member';
  const action=self?'request':data.action;
  expect(['request','entry','exit','authorize'].includes(action)&&(self||action!=='request'));
  if(!self&&!device)requireRight(ctx,'checkins.write');
  let user,key,visit,decision,source=device?'device':self?'self':'reception';
  async function finish(code,granted=false,details={}){
    const event=await record(c,ctx,{user,key,visit,action,source,code,granted,details});
    const result={event,code,granted,recorded:['ENTRY_CONFIRMED','EXIT_CONFIRMED','ACCESS_OVERRIDE_GRANTED','EXTERNAL_ENTRY_FLAGGED'].includes(code)};
    if(!device&&!self)Object.assign(result,{visit,user,warnings:decision?.warnings,canOverride:decision?.canOverride});
    return result;
  }
  if(device||self||data.credential){
    if(!device)feature(ctx);
    const match=await identify(c,ctx,data.credential,ctx.namespace||data.namespace,self);
    key=match.key;
    if(match.code)return finish(match.code);
    if(!device&&!self)source=match.qr?'qr':'credential';
    user=match.user;
  }else user=idOf(data.user_id);
  const u=await subject(c,ctx,user);
  if(!u){user=null;return finish('MEMBER_NOT_FOUND');}
  if(device&&ctx.delayed)return finish('REVIEW_REQUIRED',false,{reason:'Delayed or future event'});
  if(device&&ctx.externalAuthority)source='external';
  const {rows:[open]}=await c.query("SELECT id,branch_id,check_in_time FROM attendance WHERE gym_id=$1 AND user_id=$2 AND visit_state='open' FOR UPDATE",[g,user]);
  if(!device&&!self&&!ctx.owner&&!u.eligible&&u.home_branch_id!==b&&open?.branch_id!==b){
    user=null;return finish('BRANCH_NOT_ALLOWED');
  }
  const now=ctx.time||new Date();
  if(device){
    const {rows:[latest]}=await c.query("SELECT max(occurred_at) AS last FROM access_events WHERE gym_id=$1 AND user_id=$2 AND code IN ('ENTRY_CONFIRMED','EXIT_CONFIRMED','ACCESS_OVERRIDE_GRANTED','EXTERNAL_ENTRY_FLAGGED')",[g,user]);
    if(latest.last&&latest.last>now)return finish('REVIEW_REQUIRED',false,{reason:'Out of order'});
  }
  // Exit logging is independent of entry eligibility. No response commands a physical lock.
  if(action==='exit'){
    if(!open||open.branch_id!==b)return finish('NO_OPEN_VISIT',true);
    if(open.check_in_time>now)return finish('REVIEW_REQUIRED',true);
    visit=open.id;
    await c.query("UPDATE attendance SET check_out_time=$3,visit_state='completed',exit_source=$4,updated_visit_at=now() WHERE gym_id=$1 AND id=$2",[g,visit,now,source]);
    return finish('EXIT_CONFIRMED',true);
  }
  if(!u.eligible){
    if(!ctx.owner&&u.home_branch_id!==b)user=null;
    return finish('BRANCH_NOT_ALLOWED');
  }
  if(open)return finish(open.branch_id===b?'DUPLICATE_ENTRY':'OPEN_AT_OTHER_BRANCH');
  decision=await evaluate(c,ctx,u,now);
  const details={warnings:decision.warnings||[],reasons:decision.reasons||[]};
  let override=false;
  const discrepancy=ctx.externalAuthority&&decision.code!=='ACCESS_GRANTED';
  if(discrepancy){
    details.discrepancy=decision.code;
    source='external';
  }else if(decision.code!=='ACCESS_GRANTED'){
    if(action!=='entry'||device||!decision.canOverride||!data.override)return finish(decision.code,false,details);
    requireRight(ctx,'access.override');
    expect(typeof data.override==='string'&&data.override.trim().length>=5&&data.override.length<=300,'Provide the override reason');
    details.reason=data.override.trim();override=true;
    await audit(c,{scope:'gym',id:actor},'access.override',g,String(user),{branch:b,...details});
  }
  if(self){
    expect((await siteRules(c,ctx)).self,'Self requests disabled',403);
    return finish('AWAITING_STAFF_CONFIRMATION',false,details);
  }
  if(action==='authorize')return finish('ACCESS_GRANTED',true,details);
  const {rows:[added]}=await c.query(`INSERT INTO attendance(gym_id,branch_id,user_id,created_by,visit_state,entry_source,check_in_time)
    VALUES($1,$2,$3,$4,'open',$5,$6) RETURNING id`,[g,b,user,device?null:actor,source,now]);
  visit=added.id;
  if(discrepancy)return finish('EXTERNAL_ENTRY_FLAGGED',false,details);
  return finish(override?'ACCESS_OVERRIDE_GRANTED':'ENTRY_CONFIRMED',true,details);
}

export async function resolveEvent(c,ctx,data){
  requireRight(ctx,'access.correct');
  expect(typeof data.reason==='string'&&data.reason.trim().length>=5&&data.reason.length<=300,'Enter a resolution note');
  expect(typeof data.id==='string'&&/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(data.id));
  const {g,b,actor}=ctx;
  const {rows:[old]}=await c.query(`SELECT id,user_id,code,attendance_id FROM access_events
    WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2 AND id=$3 FOR UPDATE`,[g,b,data.id]);
  expect(old&&['REVIEW_REQUIRED','NO_OPEN_VISIT','OPEN_AT_OTHER_BRANCH','EXTERNAL_ENTRY_FLAGGED'].includes(old.code),'Event unavailable',404);
  const visit=data.visit?idOf(data.visit):old.attendance_id;
  if(visit){
    const link=await c.query('SELECT 1 FROM attendance WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2 AND user_id=$3 AND id=$4',[g,b,old.user_id,visit]);
    expect(link.rowCount,'Select the matching visit',409);
  }
  const details={resolves:old.id,reason:data.reason.trim()};
  const event=await record(c,ctx,{user:old.user_id,visit,action:'resolution',source:'reception',code:'EVENT_REVIEWED',granted:false,details});
  await audit(c,{scope:'gym',id:actor},'access.reviewed',g,old.id,{event,visit});
  return {event};
}

export async function correct(c,ctx,data){
  requireRight(ctx,'access.correct');
  const {g,b,actor}=ctx;
  expect(typeof data.reason==='string'&&data.reason.trim().length>=5&&data.reason.length<=300,'A reason is required');
  await c.query(`SELECT id FROM users WHERE gym_id=$1 AND id=(SELECT user_id FROM attendance
    WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2 AND id=$3) FOR UPDATE`,[g,b,idOf(data.id)]);
  const {rows:[old]}=await c.query('SELECT id,user_id,visit_state,check_in_time,check_out_time,exit_source FROM attendance WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2 AND id=$3 FOR UPDATE',[g,b,idOf(data.id)]);
  expect(old&&old.visit_state!=='void','Visit unavailable',409);
  const state=data.state;
  expect(['closed','corrected','void'].includes(state)&&!(state==='closed'&&old.check_out_time),'Invalid correction');
  const end=state==='corrected'?new Date(data.end):state==='void'?old.check_out_time:null;
  const start=state==='corrected'&&data.start?new Date(data.start):old.check_in_time;
  if(state==='corrected'){
    expect(end>=start&&end<=new Date(),'Use observed visit times in the past');
    const {rows}=await c.query(`SELECT id FROM attendance WHERE gym_id=$1 AND user_id=$2 AND id<>$3 AND visit_state NOT IN ('void','legacy','closed')
      AND check_in_time<$5 AND (check_out_time IS NULL OR check_out_time>$4)`,[g,old.user_id,old.id,start,end]);
    expect(!rows.length,'Overlapping visit',409);
  }
  await c.query("UPDATE attendance SET visit_state=$3,check_in_time=$4,check_out_time=$5,exit_source='staff_correction',updated_visit_at=now() WHERE gym_id=$1 AND id=$2",[g,old.id,state,start,end]);
  const details={old,state,start,end,reason:data.reason.trim()};
  const event=await record(c,ctx,{user:old.user_id,visit:old.id,action:'correction',source:'reception',code:'VISIT_CORRECTED',granted:false,details});
  await audit(c,{scope:'gym',id:actor},'access.correction',g,String(old.id),{event,state});
  return {event};
}
