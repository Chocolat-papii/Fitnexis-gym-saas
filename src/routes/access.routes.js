import {searchMembers} from '../services/member.service.js';
import express from 'express';
import {transaction,audit} from '../services/audit.service.js';
import {hasPermission,requirePermission} from '../security/roles.js';
import {requireAuth} from '../middleware/requireAuth.js';
import {rateLimit} from '../middleware/rateLimit.js';
import {billingCsrf} from '../middleware/billingCsrf.js';
import {branchId,context,expect,feature,requireRight,rules,subject,siteRules} from '../services/accessPolicy.js';
import {credential,issueQr} from '../services/accessCredentials.js';
import {processAccess,correct,resolveEvent} from '../services/accessEvents.js';
import {ingest,manageDevice} from '../services/accessGateway.js';
import {analytics,history,live} from '../services/accessReports.js';

export function response(fn){
  return async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{
      const result=await transaction(c=>fn(c,req));
      if(typeof result==='string')return res.attachment('attendance.csv').type('text/csv').send(result);
      res.status(result.status&&Number.isInteger(result.status)?result.status:200).json(result);
    }catch(e){
      if(e.accessStatus)return res.status(e.accessStatus).json({error:e.message});
      if(e.code==='23505')return res.status(409).json({error:'Already registered. Check existing records.'});
      console.error('Access request failed',e.code||e.name);
      res.status(500).json({error:'Access service unavailable. Please retry.'});
    }
  };
}
export const gateway=[rateLimit('gateway',1200,1),express.raw({type:'application/json',limit:'8kb',inflate:false}),response((c,req)=>ingest(c,req.headers,req.body))];

function scoped(fn,list=false){
  return response(async(c,req)=>{
    const data=req.body||{};
    const ctx=await context(c,req.gymId,req.user,data.branch_id,{list});
    return fn(c,ctx,data);
  });
}
export const memberAccess=express.Router();
memberAccess.use(requireAuth,(req,res,next)=>req.user.role==='member'?next():res.sendStatus(403),billingCsrf,rateLimit('member-access',120,1));
memberAccess.post('/options',scoped(async(c,ctx)=>{
  if(!ctx.features.includes('smart_attendance'))return {branches:[]};
  const branches=[];
  for(const branch of ctx.branches){
    const site={...ctx,b:branch.id};
    if((await subject(c,site,ctx.actor,false))?.eligible)branches.push({...branch,self:(await siteRules(c,site)).self});
  }
  return {branches};
},true));
memberAccess.post('/qr',scoped((c,ctx)=>issueQr(c,ctx)));
memberAccess.post('/request',scoped((c,ctx,data)=>processAccess(c,ctx,data)));

export const staffAccess=express.Router();
staffAccess.use(requirePermission('gym','checkins.write'),billingCsrf,rateLimit('reception',600,1));
staffAccess.post('/options',scoped(async(c,ctx)=>{
  const rights=['policy','assign','override','correct','credentials','report','export','devices','consolidate'].filter(x=>hasPermission('gym',ctx.role,'access.'+x));
  const plans=rights.includes('policy')?(await c.query('SELECT id,name FROM plans WHERE gym_id=$1 ORDER BY name',[ctx.g])).rows:[];
  return {rights,branches:ctx.branches,features:ctx.features,plans};
},true));
staffAccess.post('/search',scoped(searchMembers));
staffAccess.post('/passage',scoped(async(c,ctx,data)=>{
  const result=await processAccess(c,ctx,data);
  if(data.credential&&result.user){
    const rows=await searchMembers(c,ctx,{q:String(result.user)});
    result.member=rows.find(row=>row.id===result.user);
  }
  return result;
}));
staffAccess.post('/challenge',scoped((c,ctx)=>issueQr(c,ctx,true)));
staffAccess.post('/credentials',scoped((c,ctx,data)=>{
  requireRight(ctx,'access.credentials');feature(ctx);
  return credential(c,ctx,data);
}));
staffAccess.post('/devices',scoped(manageDevice));
staffAccess.post('/visits',scoped((c,ctx,data)=>history(c,ctx,data)));
staffAccess.post('/export',scoped(async(c,ctx,data)=>{
  const report=await history(c,ctx,data,true);
  await audit(c,{scope:'gym',id:ctx.actor},'access.export',ctx.g,null,{branch:ctx.b,all:data.all===true});
  return report;
}));
staffAccess.post('/analytics',scoped(analytics));
staffAccess.post('/correct',scoped(correct));
staffAccess.post('/resolve',scoped(resolveEvent));
staffAccess.post('/live',scoped(async(c,ctx,data)=>{
  if(data.all!==true)return [await live(c,ctx)];
  requireRight(ctx,'access.consolidate');feature(ctx,'access_integrations');
  const sites=[];
  for(const branch of ctx.branches)sites.push({name:branch.name,...await live(c,{...ctx,b:branch.id})});
  return sites;
}));
staffAccess.post('/assignment',scoped(async(c,ctx,data)=>{
  requireRight(ctx,'access.assign');feature(ctx,'access_integrations');
  const u=await subject(c,ctx,data.user_id);
  expect(ctx.b&&u&&typeof data.allowed==='boolean','Choose a member and branch');
  await c.query(`INSERT INTO access_assignments(gym_id,branch_id,user_id,allowed) VALUES($1,$2,$3,$4)
    ON CONFLICT(gym_id,branch_id,user_id) DO UPDATE SET allowed=excluded.allowed`,[ctx.g,ctx.b,u.id,data.allowed]);
  await audit(c,{scope:'gym',id:ctx.actor},'access.assignment',ctx.g,String(u.id),{branch:ctx.b,allowed:data.allowed});
  return {ok:true};
}));
staffAccess.post('/policy',scoped(async(c,ctx,data)=>{
  requireRight(ctx,'access.policy');feature(ctx);
  const {g,actor}=ctx;
  const b=data.global?null:ctx.b,plan=branchId(data.plan_id);
  if(data.global)requireRight(ctx,'access.consolidate');
  if(!ctx.single&&b)feature(ctx,'access_integrations');
  if(plan)expect((await c.query('SELECT 1 FROM plans WHERE gym_id=$1 AND id=$2',[g,plan])).rowCount,'Unknown plan');
  const args=[g,b,plan];
  if(data.save===true)await c.query('SELECT id FROM gyms WHERE id=$1 FOR UPDATE',[g]);
  const {rows:[old]}=await c.query('SELECT id,rules FROM access_policies WHERE gym_id=$1 AND branch_id IS NOT DISTINCT FROM $2 AND plan_id IS NOT DISTINCT FROM $3',args);
  if(data.save!==true)return {rules:old?.rules||rules({}),configured:!!old};
  const next=rules(data.rules);
  if(old)await c.query('UPDATE access_policies SET rules=$1 WHERE id=$2 AND gym_id=$3',[next,old.id,g]);
  else await c.query('INSERT INTO access_policies(gym_id,branch_id,plan_id,rules) VALUES($1,$2,$3,$4)',[...args,next]);
  await audit(c,{scope:'gym',id:actor},'access.policy',g,null,{branch:b,plan,before:old?.rules,after:next});
  return {rules:next};
}));
