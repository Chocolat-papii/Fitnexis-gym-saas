import {hasPermission} from '../security/roles.js';
import {subscriptionAccess} from './saasBilling.service.js';
import {overdueForAccess} from './billing.service.js';
import {billingToday} from './billingDates.js';

export function expect(condition,message='Invalid request',status=400){
  if(!condition)throw Object.assign(Error(message),{accessStatus:status});
}
export function idOf(value){
  const n=Number(value);
  expect(Number.isInteger(n)&&n>0&&n<=2147483647,'Invalid identifier');
  return n;
}
export const branchId=value=>value==null||value===''?null:idOf(value);
export function requireRight(ctx,right){
  expect(hasPermission('gym',ctx.role,right),'Access denied',403);
}
export function feature(ctx,name='smart_attendance'){
  expect(ctx.features.includes(name),'Your subscription does not include this feature.',402);
}
export async function context(c,g,user,branch,options={}){
  const actor=Number(user.sub),role=user.role,owner=role==='gym_super_admin';
  const access=await subscriptionAccess(g,c);
  const features=access.allowed?access.features:[];
  const {rows}=await c.query("SELECT id,name,coalesce((to_jsonb(b)->>'is_active')::boolean,true) AS is_active FROM gym_branches b WHERE gym_id=$1 ORDER BY id",[g]);
  const active=rows.filter(b=>b.is_active);
  let branches=active;
  if(!owner&&role!=='member'){
    const {rows:grants}=await c.query('SELECT branch_id FROM staff_branch_access WHERE gym_id=$1 AND user_id=$2',[g,actor]);
    branches=active.filter(b=>grants.some(a=>a.branch_id===b.id));
  }
  if(!rows.length)branches=[{id:null,name:'Main gym'}];
  let b=branchId(branch);
  if(b===null&&active.length===1&&branches.length===1)b=branches[0].id;
  const ctx={g,b,actor,role,features,branches,single:rows.length<=1,owner,subscribed:access.allowed};
  if(!options.list)expect(branches.some(x=>x.id===b),'Choose an authorised branch.',403);
  return ctx;
}
export const defaults={requirePlan:false,grace:0,billing:'off',overdueDays:0,days:[0,1,2,3,4,5,6],start:'00:00',end:'00:00',daily:0,monthly:0,capacity:0,warn:70,critical:90,stale:16,self:false};
export function rules(input){
  const r=Object.fromEntries(Object.keys(defaults).map(k=>[k,input?.[k]??defaults[k]]));
  for(const [key,max] of Object.entries({grace:365,overdueDays:365,daily:1000,monthly:31000,capacity:1000000,warn:99,critical:100,stale:168})){
    expect(Number.isInteger(r[key])&&r[key]>=0&&r[key]<=max,'Check '+key);
  }
  expect(r.warn>0&&r.warn<r.critical&&r.stale>0,'Check thresholds and stale hours');
  expect(typeof r.self==='boolean'&&typeof r.requirePlan==='boolean'&&['off','warn','deny'].includes(r.billing),'Invalid policy');
  expect(Array.isArray(r.days)&&r.days.length&&r.days.every(d=>Number.isInteger(d)&&d>=0&&d<=6),'Choose access days');
  for(const h of [r.start,r.end])expect(typeof h==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(h),'Use HH:mm');
  return r;
}
export function inSchedule(r,now){
  const local=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Johannesburg',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(now);
  let day=new Date(billingToday(now)+'T00:00:00Z').getUTCDay();
  const overnight=r.start>r.end;
  if(overnight&&local<r.end)day=(day+6)%7;
  return r.days.includes(day)&&(r.start===r.end||(overnight?local>=r.start||local<r.end:local>=r.start&&local<r.end));
}
export async function policies(c,{g,b},plan=null){
  const {rows}=await c.query('SELECT rules,branch_id,plan_id FROM access_policies WHERE gym_id=$1 AND (branch_id IS NULL OR branch_id=$2) AND (plan_id IS NULL OR plan_id=$3) ORDER BY branch_id NULLS FIRST,plan_id NULLS FIRST',[g,b,plan]);
  return rows;
}
export async function siteRules(c,ctx){
  return (await policies(c,ctx)).at(-1)?.rules||defaults;
}
export async function subject(c,ctx,id,lock=true){
  const {g,b,single}=ctx;
  const {rows:[u]}=await c.query(`SELECT u.id,u.firstname,u.lastname,u.is_active,lower(u.status) AS status,u.home_branch_id,a.allowed
    FROM users u LEFT JOIN access_assignments a ON a.gym_id=u.gym_id AND a.user_id=u.id AND a.branch_id=$3
    WHERE u.gym_id=$1 AND u.id=$2 AND u.role='member' ${lock?'FOR UPDATE OF u':''}`,[g,idOf(id),b]);
  if(u)u.eligible=u.allowed??(u.home_branch_id===b||(!u.home_branch_id&&single));
  return u;
}
export async function evaluate(c,ctx,u,now){
  const {g,b}=ctx;
  if(!u.eligible)return {code:'BRANCH_NOT_ALLOWED'};
  if(u.status==='suspended'||u.status==='paused')return {code:'MEMBER_SUSPENDED'};
  if(!u.is_active||u.status!=='active')return {code:'MEMBER_BLOCKED'};
  const {rows:[m]}=await c.query(`SELECT plan_id,status,start_date::text,end_date::text FROM memberships
    WHERE gym_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT 1 FOR SHARE`,[g,u.id]);
  const today=billingToday(now);
  if(m&&m.status!=='active'&&m.status!=='expired')return {code:'MEMBERSHIP_'+m.status.toUpperCase().replace(/[^A-Z_]/g,'').slice(0,24)};
  if(m?.start_date>today)return {code:'MEMBERSHIP_NOT_STARTED'};
  const configured=await policies(c,ctx,m?.plan_id);
  const list=configured.length?configured.map(p=>p.rules):[defaults];
  const warnings=[],denials=new Set();
  if(!m&&list.some(r=>r.requirePlan))denials.add('MEMBERSHIP_REQUIRED');
  if(m&&(m.status==='expired'||m.end_date&&m.end_date<today)){
    const elapsed=(Date.parse(today)-Date.parse(m.end_date))/86400000;
    if(!m.end_date||elapsed<=0||list.some(r=>r.grace<elapsed))denials.add('MEMBERSHIP_EXPIRED');
    else warnings.push('EXPIRY_GRACE');
  }
  let visits;
  if(list.some(r=>r.daily||r.monthly)){
    const {rows:[v]}=await c.query(`SELECT count(*) AS monthly,count(*) FILTER(WHERE (check_in_time AT TIME ZONE 'Africa/Johannesburg')::date=$3::date) AS daily
      FROM attendance WHERE gym_id=$1 AND user_id=$2 AND visit_state<>'void'
      AND check_in_time>=date_trunc('month',$3::date::timestamp) AT TIME ZONE 'Africa/Johannesburg'`,[g,u.id,today]);
    visits=v;
  }
  for(const r of list){
    if(!inSchedule(r,now))denials.add('OUTSIDE_ACCESS_HOURS');
    if(r.daily&&visits.daily>=r.daily||r.monthly&&visits.monthly>=r.monthly)denials.add('VISIT_LIMIT_REACHED');
    if(r.billing!=='off'&&await overdueForAccess(c,g,u.id,r.overdueDays)){
      if(r.billing==='deny')denials.add('PAYMENT_OVERDUE');
      else warnings.push('PAYMENT_REVIEW');
    }
  }
  return {code:[...denials][0]||'ACCESS_GRANTED',warnings:[...new Set(warnings)],reasons:[...denials],canOverride:denials.size>0};
}
