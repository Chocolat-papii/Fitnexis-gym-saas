(()=>{
  const $=id=>document.getElementById(id), root=$('migration'), area=$('workspace'), next=$('next');
  const base='/admin/member-imports', steps=['Upload CSV','Map fields','Plans and branches','Review records','Options','Confirm','Results','Import history'];
  let step=0, file, data, options, rows, result, page=0, format='ISO', defaultAction='', welcome=false, busy=false, dirty=false, timer;
  function el(parent,tag,text='',classes=''){
    const n=document.createElement(tag);
    n.textContent=text;n.className=classes;parent.append(n);return n;
  }
  function button(parent,label,fn){
    const b=el(parent,'button',label,'btn btn-outline-secondary btn-sm m-1');
    b.onclick=()=>run(fn);return b;
  }
  function select(parent,label,choices,value,change){
    const n=el(parent,'select','','form-select');
    n.setAttribute('aria-label',label);
    for(const [val,name] of choices)n.add(new Option(name,val,false,String(value)===String(val)));
    n.onchange=()=>change(n.value);return n;
  }
  function input(parent,label,value,change,type='text'){
    const l=el(parent,'label',label,'d-block mb-2'),n=el(l,'input','','form-control');
    n.type=type;n.value=value||'';n.oninput=()=>change(n.value);return n;
  }
  function table(parent,headers){
    const t=el(el(parent,'div','','table-responsive'),'table','','table table-hover align-middle');
    const tr=el(el(t,'thead'),'tr');
    for(const h of headers)el(tr,'th',h);
    return el(t,'tbody');
  }
  function line(body,...values){
    const row=el(body,'tr');
    for(const v of values)el(row,'td',v);
    return el(row,'td');
  }
  async function api(path,body){
    const upload=body instanceof File;
    const headers={'x-billing-csrf':root.dataset.token,Accept:'application/json'};
    if(body)headers['Content-Type']=upload?'text/csv':path==='/review'?'application/vnd.fitnexis.import+json':'application/json';
    if(upload)headers['x-file-name']=encodeURIComponent(body.name);
    const res=await fetch(base+path,{headers,method:body?'POST':'GET',body:upload?body:JSON.stringify(body)});
    const json=await res.json().catch(()=>({message:'Refresh your session and try again.'}));
    if(!res.ok||json.message)throw Error(json.message||json.error||'Request failed.');
    return json;
  }
  async function run(fn){
    if(busy)return;
    busy=true;root.inert=true;$('feedback').textContent='Working…';
    try{await fn();$('feedback').textContent='';}
    catch(e){$('feedback').textContent=e.message;}
    finally{busy=false;root.inert=false;$('heading').focus({preventScroll:true});}
  }
  const progress=$('importProgress'),arc=$('importArc'),ring=progress.querySelector('[role="progressbar"]');
  let jobId,frame,displayed=0,target=0;
  function paint(value){
    displayed=value;
    arc.setAttribute('stroke-dashoffset',100-value);
    arc.style.opacity=value?0.45+value*0.0055:0;
    $('importPercent').textContent=Math.floor(value)+'%';
  }
  function updateProgress(j){
    const total=j.summary.create+j.summary.update,done=j.state==='completed';
    const count=done?total:Math.min(total,j.processed||0);
    const percent=done?100:Math.min(99,Math.floor(100*count/Math.max(total,1)));
    progress.hidden=false;
    ring.setAttribute('aria-valuenow',percent);
    const phase=done?'Import complete':count===total?'Saving changes…':count?'Importing members…':'Waiting to start…';
    if($('importPhase').textContent!==phase)$('importPhase').textContent=phase;
    $('importCount').textContent=count.toLocaleString()+' of '+total.toLocaleString()+' members '+(done?'imported':'processed');
    if(target===percent)return;
    target=percent;
    cancelAnimationFrame(frame);
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)return paint(target);
    const from=displayed,start=performance.now();
    function tick(now){
      const t=Math.min(1,Math.max(0,(now-start)/650));
      paint(t===1?target:from+(target-from)*(1-(1-t)**3));
      if(t<1)frame=requestAnimationFrame(tick);
    }
    frame=requestAnimationFrame(tick);
  }
  function show(i){
    cancelAnimationFrame(frame);progress.hidden=true;jobId=null;target=0;paint(0);
    clearTimeout(timer);step=i;area.replaceChildren();$('steps').replaceChildren();
    if(i<7)steps.slice(0,7).forEach((label,j)=>{
      const item=el($('steps'),'li',(j+1)+' · '+label,'rounded-pill px-3 py-1 '+(i===j?'bg-primary text-white':'border'));
      if(i===j)item.setAttribute('aria-current','step');
    });
    $('heading').textContent=steps[i];$('upload').hidden=i!==0;
    $('back').hidden=!i||i>=6;next.disabled=false;
    next.textContent=i===5?'Confirm import':i>=6?'New import':'Next';
    if(i===1)mapFields();
    if(i===2)assign();
    if(i===3)preview();
    if(i===4)configure();
    if(i===5){
      summary(result.summary);
      el(area,'p','Confirm the member changes above. No invoices, collections or passwords will be created. Existing account updates change phone only.');
      const plans=new Map();
      for(const r of result.records)if(r.kind==='create'&&r.plan)plans.set(r.plan.name,r.plan);
      for(const p of plans.values())el(area,'p',(p.id?'Use ':'Create ')+p.name+' · R'+p.price+' · '+p.billing_cycle);
      next.disabled=!result.id;
    }
  }
  const pretty=s=>s.replaceAll('_',' ').replace('firstname','first name').replace('lastname','last name').replace('ecname','emergency contact').replace('ephone','emergency phone');
  function mapFields(){
    el(area,'p','Map each heading once. Ignore unrelated fields. First name, last name, email and phone are required.');
    select(area,'Source dates',[['ISO','YYYY-MM-DD only'],['DMY','DD/MM/YYYY or ISO'],['MDY','MM/DD/YYYY or ISO']],format,v=>format=v);
    const body=table(area,['Source','First sample','Destination']);
    data.headers.forEach((h,i)=>select(line(body,h,data.rows[0][i].slice(0,70)),h,[['','Ignore'],...data.fields.map(f=>[f,pretty(f)])],data.mapping[i],v=>data.mapping[i]=v));
  }
  function mapped(){
    const used=data.mapping.filter(Boolean);
    if(new Set(used).size!==used.length)throw Error('Each field may only be mapped once.');
    const missing=data.fields.slice(0,4).filter(f=>!used.includes(f));
    if(missing.length)throw Error('Map '+missing.map(pretty).join(', '));
    rows=data.rows.map(values=>Object.fromEntries(data.mapping.flatMap((f,i)=>f?[[f,values[i].trim()]]:[])));
  }
  function assign(){
    el(area,'p','Review each source group. New plans are created only on confirmation. Branches are home locations.');
    for(const key of ['plan','branch']){
      const items=key==='branch'?options.branches:options.plans, groups=new Map();
      if(key==='branch'&&!items.length&&!rows.some(r=>r.branch))continue;
      for(const row of rows){
        const name=row[key]||'';
        if(!groups.has(name))groups.set(name,[]);
        groups.get(name).push(row);
      }
      const body=table(area,['Source '+key,'Members','Destination']);
      for(const [name,group] of groups){
        const cell=line(body,name||'Unspecified',group.length);
        const choices=[['','Choose '+key],...items.map(x=>[x.id,x.name]),...(key==='plan'?[['none','No membership'],['new','Configure new plan']]:[]),['exclude','Exclude group']];
        const suggestion=items.find(x=>x.name.toLowerCase()===name.toLowerCase())?.id||
          (key==='branch'&&items.length===1?items[0].id:key==='plan'&&!name?'none':'');
        const field=key+'Id',value=group[0][field]??suggestion;
        const choose=select(cell,key+' '+name,choices,value,apply);
        const extra=el(cell,'div');
        function apply(v){
          extra.replaceChildren();
          const p=group[0].newPlan||{name,billing_cycle:'monthly'};
          for(const row of group){
            row[field]=Number(v)||v;
            if(key==='plan')row.newPlan=v==='new'?p:undefined;
          }
          if(v!=='new')return;
          input(extra,'Plan name',p.name,x=>p.name=x);
          input(extra,'Price (ZAR)',p.price,x=>p.price=x);
          input(extra,'Description',p.description,x=>p.description=x);
          select(extra,'Billing frequency',['monthly','weekly','quarterly','yearly','once_off','custom'].map(x=>[x,x]),p.billing_cycle,x=>p.billing_cycle=x);
          input(extra,'Days for custom interval',p.custom_days,x=>p.custom_days=Number(x),'number');
        }
        apply(choose.value);
      }
    }
  }
  async function validate(){
    next.disabled=true;
    result=await api('/review',{filename:file.name,rows:rows.map(r=>r.planId==='exclude'||r.branchId==='exclude'?{...r,planId:null,branchId:null,action:'exclude'}:r),format,defaultAction,welcome});
  }
  function summary(s){
    el(area,'p',s.warnings+' records with warnings');
    el(area,'p',s.total+' records · '+s.create+' to create · '+s.update+' phone updates · '+s.memberships+' memberships · '+s.welcome+' portal welcomes · '+s.skip+' skipped · '+s.excluded+' excluded · '+s.duplicate+' unresolved duplicates · '+s.invalid+' invalid','fw-semibold');
    el(area,'p','Active members '+s.current+' + '+s.additional+' = '+s.projected+' / '+(s.limit||'unlimited')+(s.excess?' · Over by '+s.excess+'. Exclude rows or upgrade your subscription.':''));
  }
  function preview(){
    summary(result.summary);
    next.disabled=!result.id;
    const controls=el(area,'div','','d-flex flex-wrap gap-2 align-items-end');
    const search=input(controls,'Find a member','',()=>{page=0;draw();});
    const filter=select(el(controls,'div'),'Filter records',['all','invalid','duplicate','create','update','skip','excluded','warnings'].map(v=>[v,v]),'all',()=>{page=0;draw();});
    button(controls,'Exclude all invalid',async()=>{
      if(!confirm('Exclude all invalid rows?'))return;
      result.records.forEach((r,i)=>{if(r.kind==='invalid')rows[i].action='exclude';});
      await validate();show(3);
    });
    button(controls,'Skip matching duplicates',async()=>{defaultAction='skip';await validate();show(3);});
    const list=el(area,'div');
    function draw(){
      list.replaceChildren();
      const records=result.records.filter(r=>(filter.value==='all'||filter.value===r.kind||filter.value==='warnings'&&r.warnings.length)&&Object.values(r.v).join(' ').toLowerCase().includes(search.value.toLowerCase()));
      if(page*25>=records.length)page=0;
      const body=table(list,['Record','Member','Plan / branch','Result','Review']);
      for(const r of records.slice(page*25,page*25+25)){
        const v=r.v,cell=line(body,r.number,[v.firstname,v.lastname,v.email,v.phone].join(' '),[r.plan?.name||'—',options.branches.find(b=>b.id===r.branch)?.name||'—',v.status,v.start_date,v.end_date].join(' · '),[r.kind,r.match?'Member #'+r.match:'',...r.errors,...r.warnings].join(' '));
        button(cell,'Edit / resolve',()=>edit(r));
        button(cell,r.kind==='excluded'?'Include':'Exclude',async()=>{
          const row=rows[r.number-2];row.action=r.kind==='excluded'?'':'exclude';
          if(row.planId==='exclude'||row.branchId==='exclude')throw Error('Change the group mapping in Plans and branches.');
          await validate();show(3);
        });
      }
      el(list,'span',records.length+' matches · Page '+(page+1));
      if(page)button(list,'Previous',()=>{page--;draw();});
      if((page+1)*25<records.length)button(list,'More',()=>{page++;draw();});
    }
    draw();
  }
  function edit(record){
    const i=record.number-2,row={...rows[i]};
    area.replaceChildren();next.hidden=true;$('back').hidden=true;
    el(area,'h3','Record '+record.number);
    if(record.match)el(area,'p','Member #'+record.match+' · Current phone '+record.previousPhone+' · Incoming '+record.v.phone);
    select(area,'Resolution',[['','Default'],['skip','Skip existing'],['update','Update matched phone only'],['separate','Separate member sharing phone'],['exclude','Exclude']],row.action||'',v=>row.action=v);
    const grid=el(area,'div','','row row-cols-1 row-cols-md-3 my-3');
    for(const f of data.fields.filter(x=>!['plan','branch'].includes(x)))input(grid,pretty(f),row[f],v=>row[f]=v);
    for(const k of ['plan','branch']){
      const choices=(k==='branch'?options.branches:options.plans).map(x=>[x.id,x.name]);
      if(k==='plan')choices.push(['none','No membership']);
      if(row.newPlan&&k==='plan')choices.push(['new',row.newPlan.name]);
      select(area,k,[['','Choose '+k],...choices],row[k+'Id'],v=>row[k+'Id']=Number(v)||v);
    }
    button(area,'Save and revalidate',async()=>{rows[i]=row;await validate();next.hidden=false;show(3);});
    button(area,'Cancel',()=>{next.hidden=false;show(3);});
  }
  function configure(){
    el(area,'p','Default for matching email addresses. Per-record choices take priority.');
    select(area,'Default resolution',[['','Review individually'],['skip','Skip'],['update','Update phone only']],defaultAction,v=>defaultAction=v);
    const label=el(area,'label','','my-3'),box=el(label,'input');
    box.type='checkbox';box.checked=welcome;box.onchange=()=>welcome=box.checked;
    label.append(' Welcome '+result.summary.additional+' new active members in their portal after commit. No email or SMS.');
  }
  async function imported(id,parent,p=1){
    const list=await api('/'+id+'/members?page='+p);
    parent.replaceChildren();
    for(const u of list)el(parent,'a',u.firstname+' '+u.lastname,'d-block py-1').href='/admin/member-details/'+u.id;
    if(p>1)button(parent,'Previous',()=>imported(id,parent,p-1));
    if(list.length===25)button(parent,'More',()=>imported(id,parent,p+1));
  }
  function pollStatus(id,delay=1000){
    timer=setTimeout(async()=>{
      if(jobId!==id)return;
      if(busy)return pollStatus(id);
      try{await status(id,true);}
      catch{
        if(jobId!==id)return;
        $('feedback').textContent='Unable to refresh progress. Retrying…';
        pollStatus(id,3000);
      }
    },delay);
  }
  async function status(id,poll=false){
    const j=await api('/'+id),s=j.summary;
    if(poll&&jobId!==id)return;
    if(poll&&busy)return pollStatus(id);
    if(poll)$('feedback').textContent='';
    if(jobId!==id||!['queued','completed'].includes(j.state)){
      show(6);jobId=id;
    }
    if(j.state==='queued'||j.state==='completed')updateProgress(j);
    if(j.state==='queued'){
      $('heading').textContent='Importing members';
      if(!area.childElementCount)el(area,'p','You can leave this page and follow progress in Import history.','text-center small-note');
      pollStatus(id);
      return;
    }
    $('heading').textContent=steps[6];
    area.replaceChildren();
    el(area,'p',j.state+' · '+id+' · '+(s.filename||'File name expired')+' · administrator #'+j.actor+' · '+new Date(j.created_at).toLocaleString());
    if(j.finished_at)el(area,'p','Finished '+new Date(j.finished_at).toLocaleString()+' · '+s.total+' records · '+(s.plans||0)+' plans created');
    if(j.state==='failed'){
      el(area,'p',(s.create+s.update)+' records rolled back. '+(j.error||'No changes committed.'));
      if(j.retry){
        el(area,'a','Download mapped rows for retry','btn btn-outline-secondary').href=base+'/'+id+'/failed';
        el(area,'p','For a new import, verify phone prefixes, remap plans and branches and review duplicates again.');
      }
      if(result?.id===id)button(area,'Review and retry',async()=>{await validate();dirty=true;show(3);});
    }else if(j.finished_at){
      el(area,'p',s.create+' created · '+s.update+' updated · '+s.skip+' skipped · '+s.excluded+' excluded · '+s.memberships+' memberships · '+(s.sent?s.welcome:0)+' welcomes sent · '+(s.reversed||0)+' reversed');
      if(j.state==='completed'&&s.welcome&&!s.sent&&j.valid){
        el(area,'p','Portal welcomes pending. Reopen from history to check delivery.');
      }
    }
    if(j.valid&&j.finished_at)el(area,'a','Download outcome report','btn btn-outline-secondary').href=base+'/'+id+'/report';
    if(j.valid&&s.excluded)el(area,'a','Download exclusions','btn btn-outline-secondary').href=base+'/'+id+'/report?outcome=excluded';
    if(j.valid&&j.finished_at&&j.state!=='failed'){
      const list=el(area,'div');
      button(area,'View imported members',()=>imported(id,list));
    }
    if(j.valid&&j.state==='completed')button(area,'Reverse import',async()=>{
      const impact=await api('/'+id+'/impact');
      if(!confirm('Deactivate '+impact.deactivate+' new accounts, restore '+impact.restore+' phone numbers and cancel '+impact.cancel+' memberships? Plans remain linked. Blocked by changes or activity: '+(impact.blocked.join(', ')||'none')))return;
      const reason=prompt('Reason for reversal (omit personal information)');
      if(!reason||!confirm('Deactivate eligible new members, cancel imported memberships and restore eligible phone updates? Changed records are skipped. Delivered messages cannot be recalled.'))return;
      await api('/'+id+'/reverse',{reason,confirm:true});await status(id);
    });
  }
  async function history(p=1){
    if(dirty&&!confirm('Leave this unfinished import?'))return;
    const jobs=await api('/history?page='+p);dirty=false;next.hidden=false;show(7);
    input(area,'Search this page','',v=>{
      for(const tr of body.rows)tr.hidden=!tr.textContent.toLowerCase().includes(v.toLowerCase());
    });
    const body=table(area,['Date','File / ID','Administrator','Branches','Records','State','Details']);
    for(const j of jobs)button(line(body,new Date(j.created_at).toLocaleString(),(j.summary.filename||'File name expired')+' · '+j.id,j.actor,j.branches.join(', '),j.summary.total,j.state),'Open',()=>status(j.id));
    if(p>1)button(area,'Previous',()=>history(p-1));
    if(jobs.length===25)button(area,'More',()=>history(p+1));
    if(!jobs.length)el(area,'p','No confirmed imports yet.');
  }
  $('historyBtn').onclick=()=>run(history);
  $('file').onchange=e=>{file=e.target.files[0];dirty=!!file;};
  $('drop').ondragover=e=>e.preventDefault();
  $('drop').ondrop=e=>{e.preventDefault();file=e.dataTransfer.files[0];dirty=!!file;$('feedback').textContent=file?.name||'';};
  window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue=true;}});
  $('back').onclick=()=>run(()=>{
    if(step===2&&!confirm('Returning to field mapping resets individual edits and assignments. Continue?'))return;
    show(step-1);
  });
  next.onclick=()=>run(async()=>{
    if(step===0){
      if(!file||!file.name.toLowerCase().endsWith('.csv')||file.size>Number(root.dataset.limit))throw Error('Select a CSV within the size limit.');
      data=await api('/parse',file);options=await api('/options');
    }
    if(step===1)mapped();
    if(step===2||step===4){await validate();if(!result.id)return show(3);}
    if(step===5){
      if(!confirm('Commit these member changes?'))return;
      await api('/'+result.id+'/confirm',{confirm:true});dirty=false;return status(result.id);
    }
    if(step>=6)return location.assign(base);
    show(step+1);
  });
  if(location.hash==='#history')run(history);else show(0);
})();
