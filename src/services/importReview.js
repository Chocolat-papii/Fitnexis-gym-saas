import {hasPermission} from '../security/roles.js';
import {normalize,phone,maxRows,check,fields} from './memberCsv.js';
import {subscriptionAccess} from './saasBilling.service.js';
import {amountValue} from './billing.service.js';
import {billingCycles} from './billingCycles.js';
import {billingToday} from './billingDates.js';
import {digest} from './accessCredentials.js';

export async function scope(c,g,a,permission){
  const {rows:[user]}=await c.query('SELECT role FROM users WHERE gym_id=$1 AND id=$2 AND is_active FOR SHARE',[g,a]);
  check(user&&hasPermission('gym',user.role,'imports.'+permission),'Import access denied.');
  const owner=user.role==='gym_super_admin';
  const {rows:branches}=await c.query(`SELECT id,name FROM gym_branches b WHERE gym_id=$1 AND coalesce((to_jsonb(b)->>'is_active')::boolean,true) AND
    ($2 OR id IN (SELECT branch_id FROM staff_branch_access WHERE gym_id=$1 AND user_id=$3 FOR SHARE)) ORDER BY id FOR SHARE`,[g,owner,a]);
  const {rows:[{any}]}=await c.query('SELECT EXISTS(SELECT FROM gym_branches WHERE gym_id=$1) AS any',[g]);
  const {rows:plans}=await c.query('SELECT id,name,price,billing_cycle FROM plans WHERE gym_id=$1 AND is_active ORDER BY name FOR SHARE',[g]);
  return {branches,plans,role:user.role,unassigned:owner||!any,any};
}
export function permitted(ctx,ids){
  return ids.every(id=>id===null?ctx.unassigned:ctx.branches.some(b=>b.id===id));
}
function add(index,key,row){
  if(!key)return;
  if(!index.has(key))index.set(key,[]);
  index.get(key).push(row);
}
function planFor(raw,ctx,staged,errors){
  if(raw.planId==='new'){
    const p=raw.newPlan;
    if(!p||typeof p.name!=='string'||!p.name.trim()||p.name.length>100||!billingCycles.includes(p.billing_cycle)||
      (p.billing_cycle==='custom'&&!(Number.isInteger(p.custom_days)&&p.custom_days>=1&&p.custom_days<=3660))) {
      errors.push('Check new plan name and interval');return;
    }
    const name=p.name.trim(),index=name.toLowerCase();
    try{
      const plan={name,price:amountValue(p.price,{allowZero:true}),billing_cycle:p.billing_cycle,custom_days:p.custom_days||null,description:String(p.description||'').slice(0,500)};
      if(ctx.plans.some(x=>x.name.toLowerCase()===index)||staged.has(index)&&JSON.stringify(staged.get(index))!==JSON.stringify(plan))errors.push('Plan name already in use');
      staged.set(index,plan);
      return plan;
    }catch{errors.push('Invalid plan price');}
  }else if(raw.planId!=='none'&&(raw.plan||raw.planId)){
    const plan=ctx.plans.find(p=>p.id===raw.planId);
    if(!plan)errors.push('Map this plan');
    return plan;
  }
}
export async function review(c,g,ctx,input){
  check(Array.isArray(input.rows)&&input.rows.length&&input.rows.length<=maxRows);
  const access=await subscriptionAccess(g,c);
  check(access.allowed,'An active subscription is required.');
  const {rows:users}=await c.query('SELECT id,email,phone,external_member_ref,role,is_active,home_branch_id,xmin::text AS version FROM users WHERE gym_id=$1',[g]);
  const index=new Map(),seen=new Map(),staged=new Map(),branches=new Set();
  const summary={total:input.rows.length,create:0,update:0,skip:0,excluded:0,invalid:0,duplicate:0,memberships:0,welcome:0,
    current:users.filter(u=>u.role==='member'&&u.is_active).length,limit:Number(access.limits.members)||null,additional:0};
  for(const u of users){
    add(index,'e'+u.email.toLowerCase(),u);
    if(u.phone)add(index,'p'+phone(u.phone),u);
    if(u.external_member_ref)add(index,'r'+u.external_member_ref.toLowerCase(),u);
  }
  const today=billingToday();
  const cards=new Map();
  const registered=new Set();
  if(input.rows.some(row=>row.access_card||row.cardHash)){
    const {rows}=await c.query("SELECT digest FROM access_credentials WHERE gym_id=$1 AND namespace='local'",[g]);
    for(const row of rows)registered.add(row.digest);
  }
  const records=input.rows.map((raw,i)=>{
    check(raw&&typeof raw==='object'&&!Array.isArray(raw));
    const {v,errors}=normalize(raw,input.format,today);
    const r={number:i+2,v,errors,warnings:[]};
    const card=v.access_card;
    delete v.access_card;
    delete raw.access_card;
    if(raw.action==='exclude'){r.kind='excluded';return r;}
    if(card||raw.cardHash){
      try{
        check(access.features.includes('smart_attendance')&&hasPermission('gym',ctx.role,'access.credentials'),'Card migration is unavailable');
        check(!card?.startsWith('FX1.'),'Use a physical card identifier');
        // clean() never accepts cardHash from clients. Retain only a keyed index for the worker.
        const hash=raw.cardHash||digest(g,'local',card);
        raw.cardHash=hash;
        raw.cardMask=raw.cardMask||'••••'+card.slice(-2);
        v.access_card=raw.cardMask;
        if(registered.has(hash))errors.push('Card already registered');
        if(cards.has(hash)){
          errors.push('Duplicate card');
          cards.get(hash).errors.push('Duplicate card');
        }
        cards.set(hash,r);
        r.warnings.push('New member cards require activation at reception');
      }catch(e){errors.push(e.importError||e.accessStatus?e.message:'Invalid card');}
    }
    const keys=[v.email&&'e'+v.email,v.phone&&'p'+v.phone,v.external_member_ref&&'r'+v.external_member_ref.toLowerCase()].filter(Boolean);
    for(const k of keys)add(seen,k,r);
    r.keys=keys;
    return r;
  });
  for(const [i,r] of records.entries()){
    if(r.kind){summary.excluded++;continue;}
    const raw=input.rows[i],{v,errors,keys}=r;
    const action=raw.action||input.defaultAction;
    const branch=raw.branchId||null;
    r.branch=branch;
    const shared=keys.some(k=>k.startsWith('p')&&seen.get(k).length>1);
    const separate=raw.action==='separate';
    const matches=[...new Set(keys.filter(k=>!separate||!k.startsWith('p')).flatMap(k=>index.get(k)||[]))];
    const repeated=keys.some(k=>!k.startsWith('p')&&seen.get(k).length>1);
    if(separate){
      check(hasPermission('gym',ctx.role,'imports.resolve'));
      if(matches.length)errors.push('Email and reference must be unique');
      r.warnings.push('Shared phone accepted explicitly');
    }else if(shared)errors.push('Shared phone. Confirm separate members or correct the number.');
    const u=matches[0];
    const legacy=u&&u.home_branch_id===null&&ctx.unassigned;
    const allowed=permitted(ctx,[branch])&&(branch||legacy||(!ctx.any&&!v.branch));
    if(!allowed)errors.push('Choose an authorised home branch');
    else branches.add(branch);
    if(repeated)errors.push('Repeated identifier in file. Exclude or correct other rows.');
    if(u){
      if(!allowed||matches.length>1||u.role!=='member'||u.email.toLowerCase()!==v.email||(!legacy&&u.home_branch_id!==branch)||
        (v.external_member_ref&&u.external_member_ref?.toLowerCase()!==v.external_member_ref.toLowerCase()))errors.push('Conflicting or unavailable identity');
      else if(!repeated){
        branches.add(u.home_branch_id);
        r.match=u.id;r.previousPhone=u.phone;
        if(action==='skip')r.kind='skip';
        else if(action==='update'){
          check(hasPermission('gym',ctx.role,'imports.resolve'));
          r.kind='update';r.version=u.version;
          r.warnings.push('Only phone changes. Profile and membership otherwise preserved.');
        }else r.kind='duplicate';
      }
    }else{
      if(action==='update'&&raw.action==='update')errors.push('No existing match');
      r.kind='create';
      r.plan=planFor(raw,ctx,staged,errors);
      if(r.plan&&!v.start_date)errors.push('Membership start required');
      if(!v.joindate&&v.start_date>today)errors.push('Joining date required for a future start');
      if(!r.plan)r.warnings.push('No membership will be assigned');
      if(!v.joindate)r.warnings.push('Joining date defaults to membership start or today');
      if(!v.status||!raw.status)r.warnings.push('Status defaults to active');
    }
    if(errors.length)r.kind='invalid';
    summary[r.kind]++;
    if(r.kind==='create'){
      if(r.plan)summary.memberships++;
      if(v.status==='active'){summary.additional++;if(input.welcome===true)summary.welcome++;}
    }
    delete r.keys;
  }
  summary.warnings=records.filter(r=>r.warnings.length).length;
  summary.projected=summary.current+summary.additional;
  summary.excess=summary.limit?Math.max(0,summary.projected-summary.limit):0;
  summary.ready=Boolean(summary.create+summary.update)&&!summary.excess&&!summary.invalid&&!summary.duplicate;
  return {records,summary,branches:[...branches]};
}

// Persist only reviewed fields. Ignored source columns never enter the job.
export function clean(input){
  check(input&&Array.isArray(input.rows)&&input.rows.length<=maxRows);
  return {format:['DMY','MDY'].includes(input.format)?input.format:'ISO',welcome:input.welcome===true,
    defaultAction:['update','skip'].includes(input.defaultAction)?input.defaultAction:'',
    rows:input.rows.map(row=>{
      check(row&&typeof row==='object'&&!Array.isArray(row));
      const safe=Object.fromEntries([...fields,'action','branchId','planId'].filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]]));
      check(!safe.branchId||Number.isSafeInteger(safe.branchId));
      check(!safe.planId||['none','new'].includes(safe.planId)||Number.isSafeInteger(safe.planId));
      check(!safe.action||['skip','exclude','update','separate'].includes(safe.action));
      if(safe.planId==='new'&&row.newPlan){
        const {name,description,price,billing_cycle,custom_days}=row.newPlan;
        check([name,description,price,billing_cycle,custom_days].every(x=>x==null||['string','number'].includes(typeof x)));
        safe.newPlan={name,description,price,billing_cycle,custom_days};
      }
      return safe;
    })};
}
