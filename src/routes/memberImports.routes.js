import express from 'express';
import {transaction,audit} from '../services/audit.service.js';
import {scope,permitted} from '../services/importReview.js';
import {parseUpload,template,csv,check,maxBytes,maxRows,fields} from '../services/memberCsv.js';
import {stage,enqueue,findJob,reverse,impact} from '../services/memberImports.service.js';
import {requirePermission} from '../security/roles.js';

const router=express.Router();
router.use(requirePermission('gym','imports.read'),(req,res,next)=>{
  res.set('Cache-Control','private, no-store');
  next();
});
const action=fn=>async(req,res)=>{
  try{
    const result=await transaction(c=>fn(c,req.gymId,Number(req.user.sub),req));
    if(typeof result==='string')res.attachment('member-import.csv').type('text/csv').send(result);
    else res.json(result);
  }catch(e){
    res.status(e.importError?400:500).json({message:e.importError?e.message:'Could not process import.'});
  }
};
router.get('/',(req,res)=>res.render('admin/member-imports',{activePage:'members',gym:req.gym,maxBytes,maxRows}));
router.get('/template',(_req,res)=>res.attachment('fitnexis-members.csv').type('text/csv').send(template));
router.get('/options',action(async(c,g,a)=>{
  const {plans,branches}=await scope(c,g,a,'create');
  return {plans,branches};
}));
router.post('/parse',requirePermission('gym','imports.create'),express.raw({type:'text/csv',limit:maxBytes,inflate:false}),action(async(c,g,a,req)=>{
  check(Buffer.isBuffer(req.body),'Please upload CSV.');
  const data=await parseUpload(req.body,req.get('x-file-name')||'');
  await audit(c,{id:a,scope:'gym'},'member_import.parsed',g,null,{rows:data.rows.length});
  return data;
}));
router.post('/review',express.json({type:'application/vnd.fitnexis.import+json',limit:maxBytes*5,inflate:false}),action((c,g,a,req)=>stage(c,g,a,req.body)));
router.get('/history',action(async(c,g,a,req)=>{
  const ctx=await scope(c,g,a,'read');
  const page=Number(req.query.page||1);
  check(Number.isSafeInteger(page)&&page>0&&page<=100000);
  const allowed=ctx.branches.map(b=>b.id);
  if(ctx.unassigned)allowed.push(null);
  const {rows}=await c.query(`SELECT id,state,actor,created_at,finished_at,summary,branches,expires FROM member_imports
    WHERE gym_id=$1 AND state NOT IN ('review','expired') AND branches <@ $2::jsonb
    ORDER BY created_at DESC,id LIMIT 25 OFFSET $3`,[g,JSON.stringify(allowed),(page-1)*25]);
  return rows.filter(j=>permitted(ctx,j.branches));
}));
router.param('id',(req,res,next)=>/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(req.params.id)?next():res.sendStatus(404));
router.post('/:id/confirm',action((c,g,a,req)=>{
  check(req.body?.confirm===true,'Confirm the import.');
  return enqueue(c,g,a,req.params.id);
}));
router.get('/:id',action(async(c,g,a,req)=>{
  const {id,state,summary,processed,actor,created_at,finished_at,valid,report}=await findJob(c,g,a,req.params.id,'read',true);
  return {id,state,summary,processed,actor,created_at,finished_at,valid,retry:state==='failed'&&valid&&actor===a,error:state==='failed'?report?.[0]?.[2]:undefined};
}));
router.get('/:id/report',action(async(c,g,a,req)=>{
  const j=await findJob(c,g,a,req.params.id);
  check(j.valid&&j.report,'Report unavailable.');
  await audit(c,{id:a,scope:'gym'},'member_import.report',g,j.id);
  const rows=req.query.outcome?j.report.filter(r=>r[1]===req.query.outcome):j.report;
  return csv([['Record','Outcome','Details','Member ID','Email'],...rows]);
}));
router.get('/:id/impact',action((c,g,a,req)=>impact(c,g,a,req.params.id)));
router.get('/:id/failed',action(async(c,g,a,req)=>{
  const j=await findJob(c,g,a,req.params.id);
  check(j.actor===a&&j.valid&&j.state==='failed'&&j.payload,'Failed rows unavailable.');
  await audit(c,{id:a,scope:'gym'},'member_import.retry_export',g,j.id);
  const rows=j.payload.data.rows.filter(r=>r.action!=='exclude');
  return csv([fields,...rows.map(r=>fields.map(f=>r[f]))]);
}));
router.get('/:id/members',action(async(c,g,a,req)=>{
  const j=await findJob(c,g,a,req.params.id);
  check(j.valid&&j.report,'Report unavailable.');
  const page=Number(req.query.page||1);
  check(Number.isSafeInteger(page)&&page>0);
  const ids=j.report.filter(r=>r[3]).map(r=>r[3]).slice((page-1)*25,page*25);
  const {rows}=await c.query("SELECT id,firstname,lastname,home_branch_id FROM users WHERE gym_id=$1 AND id=ANY($2::int[]) AND role='member' ORDER BY id",[g,ids]);
  return rows.filter(u=>j.branches.includes(u.home_branch_id));
}));
router.post('/:id/reverse',action((c,g,a,req)=>{
  check(req.body?.confirm===true,'Confirm reversal.');
  return reverse(c,g,a,req.params.id,req.body.reason);
}));
router.use((err,req,res,next)=>{
  if(res.headersSent)return next(err);
  res.status(err.status===413?413:400).json({message:err.status===413?'Import exceeds size limit.':'Invalid request.'});
});
export default router;
