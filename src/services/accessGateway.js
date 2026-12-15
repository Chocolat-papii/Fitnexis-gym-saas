import {createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {encryptSecret,decryptSecret} from '../security/crypto.js';
import {audit} from './audit.service.js';
import {subscriptionAccess} from './saasBilling.service.js';
import {expect,feature,requireRight} from './accessPolicy.js';
import {namespace} from './accessCredentials.js';
import {processAccess,record} from './accessEvents.js';

const capabilities={authorize:['authorize'],events:['entry','exit'],combined:['authorize','entry','exit']};
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const identifier=/^[a-zA-Z0-9._:-]{8,100}$/;
export const signedGateway={
  provider:'fitnexis-v1',capabilities,
  verify(device,headers,raw){
    const ts=headers['x-fx-time'],nonce=headers['x-fx-nonce'],sig=headers['x-fx-signature'];
    expect(/^\d{10}$/.test(ts)&&Math.abs(Date.now()/1000-Number(ts))<=90&&typeof nonce==='string'&&identifier.test(nonce)&&/^[0-9a-f]{64}$/.test(sig),'Invalid device request',401);
    const secret=decryptSecret(device.secret,'access:'+device.id);
    const expected=createHmac('sha256',secret).update('v1.'+device.id+'.'+ts+'.'+nonce+'.').update(raw).digest();
    expect(timingSafeEqual(expected,Buffer.from(sig,'hex')),'Invalid device request',401);
    return nonce;
  },
  normalize(device,raw){
    let input;
    try{input=JSON.parse(raw.toString('utf8'));}catch{expect(false,'Expected JSON');}
    if(input?.action==='heartbeat')return {action:'heartbeat'};
    expect(typeof input?.event_id==='string'&&identifier.test(input.event_id),'Invalid event ID');
    const {action,credential,event_id,occurred_at}=input;
    expect(capabilities[device.mode]?.includes(action),'Unsupported action',403);
    expect(device.direction==='both'||device.direction===(action==='exit'?'exit':'entry'),'Wrong direction',403);
    expect(typeof credential==='string'&&/^[A-Za-z0-9._:+-]{3,128}$/.test(credential)&&!credential.startsWith('FX1.'),'Use an assigned physical credential');
    const time=new Date(occurred_at);
    expect(typeof occurred_at==='string'&&/Z$/.test(occurred_at)&&Number.isFinite(+time),'Use ISO UTC timestamps');
    const age=Date.now()-time;
    return {action,credential,event_id,time,delayed:age>90000||age< -5000};
  }
};

export async function manageDevice(c,ctx,data){
  requireRight(ctx,'access.devices');feature(ctx,'access_integrations');
  const {g,b,actor}=ctx,{action}=data;
  if(action==='list'){
    return (await c.query(`SELECT id,name,namespace,mode,direction,state,last_seen,
      CASE WHEN state<>'active' THEN state WHEN last_seen IS NULL THEN 'unknown'
      WHEN last_seen>now()-interval '5 minutes' THEN 'recently active' ELSE 'no recent contact' END AS health
      FROM access_devices WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2 ORDER BY name`,[g,b])).rows;
  }
  const id=action==='register'?randomUUID():data.id;
  expect(uuid.test(id),'Invalid device');
  const secret=['register','rotate'].includes(action)?randomBytes(32).toString('base64url'):null;
  const encrypted=secret?encryptSecret(secret,'access:'+id):null;
  const args=[id,g,b];
  if(action==='register'||action==='edit'){
    expect(typeof data.name==='string'&&data.name.trim().length>0&&data.name.length<=100&&Object.hasOwn(capabilities,data.mode)&&['entry','exit','both'].includes(data.direction),'Invalid device settings');
    expect(!(data.mode==='authorize'&&data.direction==='exit'),'Exit readers record passage only');
    args.push(data.name.trim(),data.direction,data.mode,namespace(data.namespace));
    if(action==='register'){
      await c.query('INSERT INTO access_devices(id,gym_id,branch_id,name,direction,mode,namespace,secret,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[...args,encrypted,actor]);
    }else{
      const result=await c.query("UPDATE access_devices SET name=$4,direction=$5,mode=$6,namespace=$7 WHERE id=$1 AND gym_id=$2 AND branch_id IS NOT DISTINCT FROM $3 AND state<>'revoked'",args);
      expect(result.rowCount,'Device unavailable',404);
    }
  }else{
    expect(['active','suspended','revoked','rotate'].includes(action));
    const result=await c.query(`UPDATE access_devices SET state=CASE WHEN $4='rotate' THEN state ELSE $4 END,
      secret=CASE WHEN $4='revoked' THEN NULL ELSE coalesce($5,secret) END,last_seen=NULL
      WHERE id=$1 AND gym_id=$2 AND branch_id IS NOT DISTINCT FROM $3 AND state<>'revoked'`,[...args,action,encrypted]);
    expect(result.rowCount,'Device unavailable',404);
  }
  await audit(c,{scope:'gym',id:actor},'access.device.'+action,g,id,{branch:b});
  return {id,secret};
}
export async function ingest(c,headers,raw){
  const id=headers['x-fx-device'];
  expect(typeof id==='string'&&uuid.test(id)&&Buffer.isBuffer(raw),'Invalid device request',401);
  const {rows:[device]}=await c.query("SELECT * FROM access_devices WHERE id=$1 AND state='active' FOR UPDATE",[id]);
  expect(device,'Invalid device request',401);
  const nonce=signedGateway.verify(device,headers,raw);
  const {rowCount}=await c.query('INSERT INTO access_nonces(device_id,nonce) VALUES($1,$2) ON CONFLICT DO NOTHING',[id,nonce]);
  expect(rowCount,'Replay rejected',409);
  const g=device.gym_id,b=device.branch_id,access=await subscriptionAccess(g,c);
  expect(access.allowed&&access.features.includes('access_integrations'),'Device unavailable',403);
  const {rows:branches}=await c.query("SELECT id,coalesce((to_jsonb(b)->>'is_active')::boolean,true) AS is_active FROM gym_branches b WHERE gym_id=$1",[g]);
  expect(!branches.length?b===null:branches.some(x=>x.id===b&&x.is_active),'Branch unavailable',403);
  await c.query('UPDATE access_devices SET last_seen=now() WHERE id=$1',[id]);
  const ctx={g,b,device:id,namespace:device.namespace,features:access.features,single:branches.length<=1};
  let input;
  try{input=signedGateway.normalize(device,raw);}
  catch(e){
    if(!e.accessStatus)throw e;
    const event=await record(c,ctx,{action:'error',source:'device',code:'INVALID_EVENT',granted:false});
    return {event,granted:false,code:'INVALID_EVENT',status:e.accessStatus};
  }
  if(input.action==='heartbeat')return {code:'CONNECTED'};
  const {rows:[previous]}=await c.query('SELECT id,action,code FROM access_events WHERE device_id=$1 AND external_id=$2',[id,input.event_id]);
  if(previous){
    return {event:previous.id,code:'DUPLICATE_EVENT',original:previous.code,granted:false,recorded:false};
  }
  Object.assign(ctx,{time:input.time,external:input.event_id,delayed:input.delayed,externalAuthority:device.mode==='events'});
  return processAccess(c,ctx,input);
}
