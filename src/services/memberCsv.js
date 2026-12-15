import {parse} from 'csv-parse/sync';
import {Worker} from 'node:worker_threads';
import {billingToday} from './billingDates.js';

export function setting(name,fallback){
  const n=Number(process.env['MEMBER_IMPORT_'+name]);
  return Number.isSafeInteger(n)&&n>0?n:fallback;
}
export const maxRows=setting('ROWS',10000), maxBytes=setting('BYTES',5242880);
let parsing=0;
export async function parseUpload(bytes,name){
  if(bytes.length<65536)return readCsv(bytes,name);
  check(parsing<2,'CSV processing is busy. Please retry shortly.');
  parsing++;
  try{
    const result=await new Promise((resolve,reject)=>{
      const worker=new Worker(new URL('./memberCsv.worker.js',import.meta.url),{workerData:{bytes,name}});
      worker.once('message',resolve);
      worker.once('error',reject);
      worker.once('exit',()=>reject(Error('CSV worker stopped')));
    });
    check(!result.error,result.error);
    return result.data;
  }finally{parsing--;}
}
export function check(ok,message='Invalid import data.'){
  if(!ok)throw Object.assign(Error(message),{importError:true});
}
export const fields=['firstname','lastname','email','phone','external_member_ref','joindate','birthdate','gender','street_address','city','province','postal_code','alt_phone','whatsapp_number','ecname','relationship','ephone','notes','tier','branch','plan','status','start_date','end_date'];
fields.push('access_card');
const key=s=>s.toLowerCase().replace(/[\s_.-]/g,'');
const aliases=new Map(Object.entries({
  tagid:'access_card',cardnumber:'access_card',cardid:'access_card',rfid:'access_card',
  surname:'lastname',cellphone:'phone',mobile:'phone',mobilenumber:'phone',phonenumber:'phone',emailaddress:'email',
  memberid:'external_member_ref',membershipnumber:'external_member_ref',package:'plan',membershipplan:'plan',
  datejoined:'joindate',joiningdate:'joindate',dob:'birthdate',dateofbirth:'birthdate',address:'street_address',
  expiry:'end_date',expirydate:'end_date',membershipexpirydate:'end_date',membershipstartdate:'start_date',
  membershipstatus:'status',location:'branch',gymbranch:'branch',emergencycontactname:'ecname',emergencycontactnumber:'ephone'
}));
for(const f of fields)aliases.set(key(f),f);
export function readCsv(bytes,name){
  check(/\.csv$/i.test(name)&&bytes.length<=maxBytes,'Choose a CSV within the size limit.');
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{check(false,'Save as UTF-8 CSV.');}
  check(!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text),'Binary data is unsupported.');
  const opts={skip_empty_lines:true,trim:true,max_record_size:32768};
  let data;
  for(const delimiter of [',',';']){
    try{
      const header=parse(text,{...opts,to:1,delimiter})[0];
      if(header?.length>1&&header.length<=80){
        check(!data,'Ambiguous delimiter. Quote punctuation in headings.');
        data=parse(text,{...opts,delimiter,to:maxRows+2});
      }
    }catch(e){if(e.importError)throw e;}
  }
  check(data,'Check CSV headers, quotes, row lengths and delimiters.');
  const headers=data.shift()?.map(v=>v.trim());
  check(headers?.length>=2&&headers.length<=80&&headers.every(h=>key(h)&&h.length<=100)&&new Set(headers.map(key)).size===headers.length,'Use unique, non-empty column headings (maximum 80).');
  check(data.length<=maxRows,'Too many records. Maximum '+maxRows);
  const rows=data.filter(row=>row.some(v=>v.trim()));
  check(rows.length,'No member rows found.');
  return {headers,rows,fields,mapping:headers.map(h=>aliases.get(key(h))||'')};
}
export function csv(rows){
  return '\ufeff'+rows.map(row=>row.map(v=>'"'+String(v??'').replace(/^[\s]*[=+@-]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n');
}
export const template=csv([fields,...[1,2].map(i=>fields.map(f=>({
  firstname:'EXAMPLE REMOVE',lastname:'Member '+i,email:'example'+i+'@example.invalid',phone:'082000000'+i,
  joindate:'2021-01-01',plan:'Monthly',start_date:'2021-01-01',status:'active'
})[f]))]);

export function phone(s){
  return s.replace(/[\s()\-]/g,'').replace(/^'(?=\+\d+$)/,'').replace(/^0(?=\d{9}$)|^0027(?=\d{9}$)|^27(?=\d{9}$)/,'+27');
}
export function normalize(raw,format,today=billingToday()){
  const errors=[],v={};
  for(const f of fields){
    check(typeof (raw[f]??'')==='string'&&!raw[f]?.includes('\0'));
    const value=(raw[f]??'').trim();
    if(value.length>(f==='notes'?3000:['firstname','lastname','external_member_ref'].includes(f)?100:255))errors.push(f+' too long');
    if(value)v[f]=value;
  }
  for(const f of fields.slice(0,4))if(!v[f])errors.push('Missing '+f);
  v.email=v.email?.toLowerCase();
  if(v.email&&(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)||v.email.endsWith('@example.invalid')))errors.push('Invalid or example email');
  for(const f of ['phone','ephone','alt_phone','whatsapp_number'])if(v[f]){
    v[f]=phone(v[f]);
    if(!/^(?:\+27[1-9]\d{8}|\+(?!27)[1-9]\d{7,14})$/.test(v[f]))errors.push('Invalid '+f);
  }
  for(const f of ['birthdate','joindate','start_date','end_date'])if(v[f]){
    let d=v[f];
    if(/^\d{2}\/\d{2}\/\d{4}$/.test(d)&&['DMY','MDY'].includes(format)){
      const [a,b,y]=d.split('/');
      d=format==='DMY'?[y,b,a].join('-'):[y,a,b].join('-');
    }
    if(!/^[1-9]\d{3}-\d\d-\d\d$/.test(d)||!Number.isFinite(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d)errors.push('Invalid '+f);
    v[f]=d;
  }
  if(v.birthdate>today||v.joindate>today||v.birthdate>v.joindate)errors.push('Check birth and joining dates');
  if(v.tier&&!['Gold','Bronze','Platinum'].includes(v.tier))errors.push('Invalid tier');
  v.status=(v.status||'active').toLowerCase().replace(/^canceled$/,'cancelled').replace(/^frozen$/,'paused');
  if(!['active','paused','suspended','inactive','expired','cancelled'].includes(v.status))errors.push('Unknown status');
  if(v.end_date<v.start_date||v.status==='active'&&(v.end_date<today||v.start_date>today)||v.status==='expired'&&!(v.end_date<today))errors.push('Dates conflict with status');
  return {v,errors};
}
