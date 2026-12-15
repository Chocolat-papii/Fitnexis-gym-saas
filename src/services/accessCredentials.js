import {randomBytes,createHmac} from 'node:crypto';
import QRCode from 'qrcode';
import {audit} from './audit.service.js';
import {expect,feature,subject,siteRules,requireRight,idOf} from './accessPolicy.js';

export function namespace(value='local'){
  expect(typeof value==='string'&&/^[a-z0-9_-]{1,32}$/.test(value)&&value!=='qr','Invalid credential namespace');
  return value;
}
export function digest(g,ns,value){
  expect(typeof value==='string'&&/^[A-Za-z0-9._:+-]{3,128}$/.test(value),'Invalid credential format');
  const secret=process.env.SECURITY_ENCRYPTION_KEY;
  expect(secret&&Buffer.from(secret,'base64').length===32,'Access credential key is unavailable.',503);
  return createHmac('sha256',Buffer.from(secret,'base64')).update(JSON.stringify(['access',g,ns,value])).digest('hex');
}
export async function credential(c,ctx,data){
  const {g,b,actor}=ctx;
  const u=await subject(c,ctx,data.user_id);
  expect(u&&(u.eligible||ctx.owner),'Member unavailable',404);
  const args=[g,b,u.id];
  if(data.action==='list'){
    return (await c.query(`SELECT id,masked,kind,namespace,state,expires_at,last_used FROM access_credentials
      WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2 AND user_id=$3 AND kind NOT LIKE '%qr' ORDER BY id DESC`,args)).rows;
  }
  const ns=namespace(data.namespace);
  const action=data.action;
  let id;
  if(action==='replace'||['active','revoked','suspended','lost'].includes(action)){
    const {rows:[old]}=await c.query(`UPDATE access_credentials SET state=$5
      WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2 AND user_id=$3 AND id=$4
      AND kind NOT LIKE '%qr' AND state IN ('pending','active','suspended') RETURNING id`,
      [...args,idOf(data.id),action==='replace'?'replaced':action]);
    expect(old,'Credential cannot be changed',409);id=old.id;
  }
  if(action==='issue'||action==='replace'){
    expect(['card','tag','external'].includes(data.kind),'Invalid credential type');
    expect(!String(data.value).startsWith('FX1.'),'Reserved QR prefix');
    const hash=digest(g,ns,data.value);
    const expires=data.expires_at||null;
    expect(!expires||Date.parse(expires)>Date.now(),'Choose a future expiry');
    const {rows:[added]}=await c.query(`INSERT INTO access_credentials(gym_id,branch_id,user_id,namespace,kind,digest,masked,state,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'active',$8) RETURNING id`,[...args,ns,data.kind,hash,'••••'+data.value.slice(-2),expires]);
    id=added.id;
  }
  expect(id);
  await audit(c,{scope:'gym',id:actor},'access.credential.'+action,g,String(id),{branch:b,user:u.id});
  return {id};
}
export async function issueQr(c,ctx,branch=false){
  feature(ctx);
  const {g,b,actor}=ctx;
  if(branch){
    requireRight(ctx,'checkins.write');
    expect((await siteRules(c,ctx)).self,'Member requests disabled',403);
    await c.query('SELECT id FROM gyms WHERE id=$1 FOR UPDATE',[g]);
  }else{
    expect(ctx.role==='member'&&(await subject(c,ctx,actor))?.eligible,'Branch unavailable',403);
  }
  const user=branch?null:actor,kind=branch?'branch_qr':'member_qr';
  const token='FX1.'+randomBytes(32).toString('base64url');
  await c.query(`UPDATE access_credentials SET state='revoked' WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2
    AND user_id IS NOT DISTINCT FROM $3 AND kind=$4 AND state='active'`,[g,b,user,kind]);
  const lifetime=branch?45:30;
  const {rows:[qr]}=await c.query(`INSERT INTO access_credentials(gym_id,branch_id,user_id,namespace,kind,digest,state,expires_at)
    VALUES($1,$2,$3,'qr',$4,$5,'active',clock_timestamp()+$6::int*interval '1 second') RETURNING expires_at`,
    [g,b,user,kind,digest(g,'qr',token),lifetime]);
  return {image:await QRCode.toDataURL(token,{width:420,margin:4}),expires:qr.expires_at,lifetime};
}
export async function identify(c,ctx,value,ns='local',self=false){
  const {g,b}=ctx;
  const qr=typeof value==='string'&&value.startsWith('FX1.');
  if(qr||self)feature(ctx);
  ns=qr?'qr':namespace(ns);
  const {rows:[key]}=await c.query(`SELECT id,user_id,state,kind,expires_at<=clock_timestamp() AS expired FROM access_credentials
    WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2 AND namespace=$3 AND digest=$4 FOR UPDATE`,[g,b,ns,digest(g,ns,value)]);
  if(!key||self!==(key.kind==='branch_qr'))return {code:'CREDENTIAL_INVALID'};
  if(key.expired)return {code:'CREDENTIAL_EXPIRED',key:key.id};
  if(key.state!=='active')return {code:key.state==='used'?'QR_ALREADY_USED':'CREDENTIAL_REVOKED',key:key.id};
  await c.query("UPDATE access_credentials SET last_used=now(),state=CASE WHEN namespace='qr' THEN 'used' ELSE state END WHERE id=$1",[key.id]);
  return {key:key.id,user:self?ctx.actor:key.user_id,qr};
}
