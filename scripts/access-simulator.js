import {createHmac,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';

// Trigger one synthetic message per invocation. Never assume an authorization was an entry.
export async function simulate({port,device,secret,action='heartbeat',credential,eventId=randomUUID(),occurredAt=new Date().toISOString()}){
  if(!Number.isInteger(port)||port<1||port>65535||!device||!secret)throw Error('Set the local port and test device credentials.');
  if(!['heartbeat','authorize','entry','exit'].includes(action))throw Error('Choose heartbeat, authorize, entry or exit.');
  if(action!=='heartbeat'&&!credential)throw Error('Supply a synthetic credential.');
  const body=JSON.stringify(action==='heartbeat'?{action}:{event_id:eventId,action,occurred_at:occurredAt,credential});
  const nonce=randomUUID(),ts=String(Math.floor(Date.now()/1000));
  const signature=createHmac('sha256',secret).update('v1.'+device+'.'+ts+'.'+nonce+'.').update(body).digest('hex');
  const response=await fetch('http://127.0.0.1:'+port+'/api/access/v1/events',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),body,
    headers:{'Content-Type':'application/json','x-fx-device':device,'x-fx-time':ts,'x-fx-nonce':nonce,'x-fx-signature':signature}
  });
  const result=await response.json();
  return {status:response.status,eventId:action==='heartbeat'?undefined:eventId,code:result.code,granted:result.granted,recorded:result.recorded};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const env=process.env;
  if(env.NODE_ENV==='production'||env.ACCESS_SIMULATOR!=='local-test')throw Error('Use only with an isolated local test gym.');
  const result=await simulate({port:Number(env.PORT||3000),device:env.ACCESS_DEVICE_ID,secret:env.ACCESS_DEVICE_SECRET,
    action:process.argv[2],credential:env.ACCESS_TEST_CARD,eventId:env.ACCESS_TEST_EVENT,occurredAt:env.ACCESS_TEST_TIME});
  console.log(result);
  if(result.status!==200)process.exitCode=1;
}
