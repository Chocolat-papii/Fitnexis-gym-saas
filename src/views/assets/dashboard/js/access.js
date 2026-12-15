(()=>{
  const $=id=>document.getElementById(id),member=$('memberAccess'),root=member||$('access');
  if(!root)return;
  const site=$('site'),tools=$('tools'),out=$('output'),notice=$('notice');
  let options,tab,stream,timer,generation=0,busy=false;
  const smart=()=>options.features.includes('smart_attendance');
  const devices=()=>options.features.includes('access_integrations');
  const can=key=>options.rights.includes(key);
  const pretty=s=>String(s).replaceAll('_',' ');
  const date=v=>v?new Date(v).toLocaleString('en-ZA',{timeZone:'Africa/Johannesburg'}):'—';
  const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Johannesburg'}).format(new Date());
  function el(parent,tag,text='',css=''){
    const node=document.createElement(tag);
    node.className=css;node.textContent=text;parent.append(node);return node;
  }
  const panel=(p=out)=>el(p,'section','','glass-card p-3 rounded-4 mb-3');
  const title=(p,text)=>el(p,'h2',text,'h5 mb-3');
  const row=p=>el(p,'div','','access-tools mb-3');
  const hint=(p,text)=>el(p,'p',text,'small text-body-secondary my-2');
  function message(text,type='info'){
    notice.className=text?'alert alert-'+type:'';
    notice.textContent=text;
  }
  async function perform(fn){
    if(busy)return;
    busy=true;site.disabled=true;message('');
    try{await fn();}
    catch(e){message(e.message,'danger');}
    finally{busy=false;site.disabled=false;}
  }
  function button(p,text,fn,style='outline-primary'){
    const btn=el(p,'button',text,'btn btn-'+style);
    btn.type='button';btn.onclick=()=>perform(fn);return btn;
  }
  function field(p,label,value='',type='text'){
    const n=el(el(p,'label',label),'input','','form-control');
    n.type=type;n.value=value;n.autocomplete='off';return n;
  }
  function select(p,label,items,value){
    const n=el(el(p,'label',label),'select','','form-select');
    for(const item of items){
      const [key,name]=Array.isArray(item)?item:[item,pretty(item)];
      n.add(new Option(name,key));
    }
    if(value!==undefined)n.value=String(value);
    return n;
  }
  function toggle(p,label,checked=false){
    const l=el(p,'label','','d-flex align-items-center gap-2 my-2');
    const n=el(l,'input','','form-check-input');n.type='checkbox';n.checked=checked;l.append(label);return n;
  }
  async function api(path,data={}){
    const res=await fetch((member?'/member':'/admin')+'/access/'+path,{
      method:'POST',headers:{'Content-Type':'application/json','x-billing-csrf':root.dataset.csrf,Accept:'application/json'},
      body:JSON.stringify({...data,branch_id:site.value||null})
    });
    if(res.ok&&path==='export'){
      const url=URL.createObjectURL(await res.blob()),link=document.createElement('a');
      link.download='attendance.csv';link.href=url;link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);return;
    }
    const j=await res.json().catch(()=>null);
    if(!res.ok||!j)throw Error(j?.error||j?.message||'Could not load access data. Refresh your session.');
    return j;
  }
  function table(p,list,keys,actions){
    if(!list.length)return hint(p,'No records in this selection.');
    const t=el(el(p,'div','','table-responsive'),'table','','table align-middle');
    const header=el(el(t,'thead'),'tr');
    for(const key of keys)el(header,'th',pretty(key));
    if(actions)el(header,'th','Actions');
    const body=el(t,'tbody');
    for(const item of list){
      const tr=el(body,'tr');
      for(const key of keys){
        const value=item[key];
        el(tr,'td',typeof value==='string'&&/^\d{4}-\d\d-\d\dT/.test(value)?date(value):value??'—');
      }
      if(actions)actions(el(tr,'td'),item);
    }
  }
  function stop(){
    clearTimeout(timer);generation++;
    stream?.getTracks().forEach(t=>t.stop());stream=null;
  }
  window.addEventListener('pagehide',stop);
  let passOpen=false;
  function hidePass(){
    stop();passOpen=false;out.replaceChildren();
    if($('passToggle'))$('passToggle').textContent='Show my QR';
  }
  document.addEventListener('visibilitychange',()=>{
    if(member&&document.hidden)hidePass();
  });
  window.addEventListener('pagehide',()=>{if(member)hidePass();});
  async function rotatePass(version){
    if(version!==generation||!passOpen)return;
    out.textContent='Refreshing code…';
    try{
      const start=performance.now(),result=await api('qr');
      const duration=result.lifetime*1000;
      if(version!==generation||!passOpen)return;
      out.replaceChildren();
      const clock=el(out,'div','','fx-pass-clock');
      clock.innerHTML='<svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="56" stroke="#204365"/><circle cx="60" cy="60" r="56" pathLength="100" stroke-dasharray="100" transform="rotate(-90 60 60)"/></svg>';
      const arc=clock.querySelector('circle:last-child');
      const image=el(clock,'img');image.alt='One-use membership QR';image.src=result.image;
      const caption=el(out,'p','','fx-pass-time');
      el(out,'small','Present once at reception. Keep this code private.');
      const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
      function tick(){
        if(version!==generation)return;
        const left=duration-(performance.now()-start);
        if(left<=0){rotatePass(version);return;}
        caption.textContent='New code in '+Math.ceil(left/1000)+'s';
        arc.setAttribute('stroke-dashoffset',100*(1-left/duration));
        timer=setTimeout(tick,Math.min(left,reduced?1000:100));
      }
      tick();
    }catch(e){
      if(version===generation){hidePass();message(e.message,'danger');}
    }
  }
  async function qr(){
    stop();out.replaceChildren();
    const result=await api('challenge');
    const image=el(out,'img','','img-fluid rounded-4 my-3');
    image.alt=member?'One-use membership code':'Branch request code';image.src=result.image;
    const caption=el(out,'p');
    function tick(){
      const seconds=Math.ceil((Date.parse(result.expires)-Date.now())/1000);
      if(seconds<=0){image.remove();caption.textContent='Code expired. Generate a new one.';return;}
      caption.textContent=(member?'Present once to staff. ':'One request only. Staff must confirm arrival. ')+seconds+' seconds remaining';
      timer=setTimeout(tick,500);
    }
    tick();
  }
  async function camera(handle){
    if(!navigator.mediaDevices?.getUserMedia||!window.BarcodeDetector)throw Error('Camera scanning is unavailable here. Use a USB scanner or ask reception to search by name.');
    stop();out.replaceChildren();
    const detector=new BarcodeDetector({formats:['qr_code']});
    try{stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'},audio:false});}
    catch{throw Error('Camera permission or camera unavailable. Use member search at reception.');}
    const video=el(out,'video','','img-fluid');video.muted=true;video.playsInline=true;video.srcObject=stream;
    button(out,'Stop camera',()=>{stop();out.replaceChildren();});
    try{await video.play();}catch{stop();throw Error('Camera playback unavailable.');}
    const version=generation;
    async function detect(){
      if(version!==generation)return;
      try{
        const [code]=await detector.detect(video);
        if(version!==generation)return;
        if(code&&!busy){
          stop();out.replaceChildren();
          return perform(()=>handle(code.rawValue));
        }
        timer=setTimeout(detect,250);
      }catch{stop();message('Scan unavailable. Use member search at reception.','danger');}
    }
    timer=setTimeout(detect,300);
  }
  function digital(){
    passOpen=false;
    const togglePass=button(tools,'Show my QR',async()=>{
      if(passOpen)return hidePass();
      stop();passOpen=true;togglePass.textContent='Hide QR';
      await rotatePass(generation);
    },'primary');
    togglePass.id='passToggle';
    if(options.branches[site.selectedIndex].self)button(tools,'Scan branch QR',()=>{hidePass();return camera(async credential=>{
      const j=await api('request',{credential});
      message(j.code==='AWAITING_STAFF_CONFIRMATION'?'Request sent. Ask staff to confirm your arrival.':pretty(j.code));
    });});
  }
  async function passage(action,data){
    const result=await api('passage',{action,...data});
    const feedback=pretty(result.code)+(result.user?' · Member #'+result.user:'')+(result.warnings?.length?' · '+result.warnings.map(pretty).join(', '):'');
    message(feedback,result.recorded||result.code==='ACCESS_GRANTED'?'success':'warning');
    if(result.canOverride&&can('override')&&result.user&&action==='entry'){
      button(notice,'Override once',async()=>{
        const reason=prompt('Why should this member be admitted? This decision is audited.');
        if(reason&&confirm('Confirm this member has entered?'))await passage('entry',{user_id:result.user,override:reason});
      },'warning');
    }
    if(result.user&&data.credential&&$('memberQuery')){
      $('memberQuery').value=String(result.user);
      await search(String(result.user));
    }else if(result.recorded&&$('memberQuery')?.value)await search($('memberQuery').value);
  }
  function enter(input,fn){
    input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();perform(fn);}});
  }
  function reception(){
    title(tools,'Reception');
    const bar=row(tools),input=field(bar,'Member name, email, phone or number');
    input.id='memberQuery';
    const find=()=>search(input.value);
    button(bar,'Find member',find,'primary');enter(input,find);
    if(smart()){
      const reader=row(tools);
      const action=select(reader,'Scan action',[['authorize','Check eligibility'],['entry','Confirm entry'],['exit','Confirm exit']]);
      const ns=field(reader,'Reader namespace','local');
      const code=field(reader,'Card, tag or QR scanner','','password');
      const send=async credential=>{code.value='';await passage(action.value,{credential,namespace:ns.value});code.focus();};
      const scan=()=>send(code.value.trim());
      button(reader,'Submit scan',scan);enter(code,scan);
      button(reader,'Full-screen scanner',()=>{
        stop();out.replaceChildren();
        window.openReceptionScanner({
          branch:site.selectedOptions[0].text,action:action.value,
          scan:(credential,direction)=>api('passage',{action:direction,credential,namespace:ns.value})
        });
      },'primary');
      button(reader,'Branch QR',qr);
      hint(tools,'Select the direction before scanning. A QR can be used only once. Branch requests require staff confirmation.');
    }
    hint(tools,'Record entry only after arrival. Checkout records a departure and never controls physical exit.');
    input.focus();
  }
  async function search(q){
    const results=await api('search',{q});
    stop();out.replaceChildren();
    const box=panel();
    if(!results.length)return hint(box,'No matching members at this branch.');
    for(const u of results){
      const card=el(box,'div','','access-member');
      if(u.profile_picture){
        const image=el(card,'img','','rounded-circle me-2');
        image.width=image.height=48;image.alt='';image.loading='lazy';
        image.onerror=()=>image.remove();image.src=u.profile_picture;
      }
      el(card,'strong',u.firstname+' '+u.lastname+' · #'+u.id);
      hint(card,[u.is_active?u.status:'Inactive',u.plan||'No plan',u.membership_status,u.end_date?'Ends '+u.end_date:'',u.visit?'Inside since '+date(u.check_in_time):'',u.eligible?'':'Branch restricted'].filter(Boolean).join(' · '));
      const actions=row(card),data={user_id:u.id};
      if(u.visit)button(actions,'Check out',()=>passage('exit',data),'primary');
      else{
        button(actions,'Check eligibility',()=>passage('authorize',data));
        button(actions,'Check in',()=>passage('entry',data),'primary');
      }
      if(can('credentials')&&smart())button(actions,'Credentials',()=>cards(u));
      el(actions,'a','View profile','btn btn-outline-secondary').href='/admin/member-details/'+u.id;
      if(can('assign')&&devices()&&site.value)button(actions,u.eligible?'Block branch':'Allow branch',async()=>{
        if(!confirm('Change access for this member at the selected branch?'))return;
        await api('assignment',{...data,allowed:!u.eligible});await search(q);
      });
    }
  }
  async function cards(u){
    const call=(action,data={})=>api('credentials',{action,user_id:u.id,...data});
    const keys=await call('list');
    out.replaceChildren();const box=panel();title(box,'Credentials · '+u.firstname+' '+u.lastname);
    const bar=row(box),kind=select(bar,'Type',['card','tag','external']),namespace=field(bar,'Namespace','local');
    const value=field(bar,'New identifier','','password'),expiry=field(bar,'Optional expiry','','datetime-local');
    const issue=async id=>{
      const key=value.value.trim();value.value='';
      if(!key)throw Error('Enter the new identifier first.');
      await call(id?'replace':'issue',{id,kind:kind.value,namespace:namespace.value,value:key,expires_at:expiry.value?new Date(expiry.value).toISOString():null});
      await cards(u);
    };
    button(bar,'Issue',()=>issue(),'primary');
    table(box,keys,['masked','namespace','kind','state','last_used','expires_at'],(td,k)=>{
      if(!['active','pending','suspended'].includes(k.state))return;
      for(const action of [k.state==='active'?'suspended':'active','lost','revoked','replace']){
        button(td,action==='active'?'Activate':action==='suspended'?'Suspend':action,async()=>{
          if(!confirm('Confirm credential change to '+action+'?'))return;
          if(action==='replace')return issue(k.id);
          await call(action,{id:k.id});await cards(u);
        });
      }
    });
    button(box,'Return to search',()=>search($('memberQuery').value));
  }
  function filters(analytics){
    const bar=row(tools),from=field(bar,'From',today(),'date'),to=field(bar,'To',today(),'date'),user=field(bar,'Member ID','','number');
    const all=can('consolidate')&&devices()?toggle(bar,'All branches'):null;
    const kind=analytics?null:select(bar,'Records',['visits','events']);
    const filter=analytics?null:field(bar,'State, source or event code');
    const plan=!analytics&&options.plans.length?select(bar,'Current plan',[['','All'],...options.plans.map(p=>[p.id,p.name])]):null;
    const device=!analytics&&devices()?field(bar,'Device ID for events'):null;
    return ()=>({from:from.value,to:to.value,user_id:user.value,all:!!all?.checked,kind:kind?.value,filter:filter?.value,plan_id:plan?.value,device:device?.value});
  }
  async function log(){
    title(tools,'Attendance & access history');
    const params=filters(false),actions=row(tools);
    async function load(page=1){
      const data=params(),events=data.kind==='events';
      const records=await api('visits',{...data,page});
      out.replaceChildren();const box=panel();
      table(box,records,events?['received_at','occurred_at','user_id','action','source','code','actor','reason','device_id','attendance_id']:['id','user_id','branch_id','check_in_time','check_out_time','visit_state','entry_source'],data.all?null:(td,v)=>{
        if(events){
          if(v.resolved)return el(td,'span','Reviewed');
          if(v.code==='AWAITING_STAFF_CONFIRMATION'&&v.user_id)button(td,'Identify member',async()=>{
            tab={name:'Reception',view:reception};await render();$('memberQuery').value=v.user_id;await search(String(v.user_id));
          });
          if(can('correct')&&['REVIEW_REQUIRED','NO_OPEN_VISIT','OPEN_AT_OTHER_BRANCH','EXTERNAL_ENTRY_FLAGGED'].includes(v.code))button(td,'Resolve',async()=>{
            const visit=prompt('Optional matching visit ID. Correct the visit separately before resolving.');
            if(visit===null)return;
            const reason=prompt('How did you resolve this? This note does not alter attendance.');
            if(reason){await api('resolve',{id:v.id,reason,visit});await load(page);}
          });
          return;
        }
        if(!can('correct'))return;
        if(v.visit_state==='void')return;
        button(td,'Correct',()=>correction(v,load));
      });
      if(page>1)button(box,'Previous',()=>load(page-1));
      if(records.length===50)button(box,'More',()=>load(page+1));
    }
    button(actions,'Apply',()=>load(),'primary');
    if(can('export'))button(actions,'Export CSV',()=>api('export',params()));
    hint(tools,'Filter visits by open, closed, legacy or completed. For events try denied, ACCESS_OVERRIDE_GRANTED, AWAITING_STAFF_CONFIRMATION or REVIEW_REQUIRED.');
    await load();
  }
  function correction(v,load){
    out.replaceChildren();const box=panel();
    title(box,'Correct visit #'+v.id);
    hint(box,'Times use this browser’s local timezone. Closing without a known departure leaves the checkout empty.');
    const bar=row(box),state=select(bar,'Action',[['corrected','Correct observed times'],...(!v.check_out_time?[['closed','Close incomplete']]:[]),['void','Void record']]);
    const start=field(bar,'Optional corrected arrival','','datetime-local'),end=field(bar,'Observed departure','','datetime-local'),reason=field(bar,'Reason');
    button(box,'Save correction',async()=>{
      if(!confirm('Change this visit and its attendance metrics?'))return;
      await api('correct',{id:v.id,state:state.value,reason:reason.value,start:start.value?new Date(start.value).toISOString():undefined,end:end.value?new Date(end.value).toISOString():undefined});
      await load();
    },'primary');
    button(box,'Cancel',()=>load());
  }
  function metrics(p,items){
    const grid=el(p,'div','','access-grid mb-3');
    for(const [label,value] of Object.entries(items)){
      const item=el(grid,'div','','border rounded-4 p-3');
      hint(item,pretty(label));el(item,'div',value??'—','access-number');
    }
  }
  function occupancy(){
    title(tools,'Recorded member occupancy');
    hint(tools,'Based on open member visits. Guests and staff are excluded. Check the latest activity before relying on these counts.');
    const all=can('consolidate')&&devices()?toggle(tools,'Compare branches'):null;
    const epoch=generation;
    async function refresh(){
      clearTimeout(timer);
      try{
        const list=await api('live',{all:!!all?.checked});
        if(epoch!==generation)return;
        out.replaceChildren();
        if(list.length>1)title(out,list.reduce((sum,r)=>sum+r.inside,0)+' recorded across branches');
        for(const r of list){
          const box=panel();title(box,(r.name||site.selectedOptions[0].text)+' · '+r.level);
          metrics(box,{Inside:r.inside,Capacity:r.capacity||'—',Utilisation:r.percent==null?'—':r.percent+'%',Entries:r.entries,Exits:r.exits,Visitors:r.visitors,Denials:r.denied,Average_minutes:r.minutes});
          if(r.capacity){const meter=el(box,'progress','','access-meter');meter.max=r.capacity;meter.value=r.inside;meter.setAttribute('aria-label','Recorded capacity');}
          if(r.stale||r.unresolved)el(box,'p',r.stale+' stale visits · '+r.unresolved+' events needing review today. The count may be inaccurate.','text-warning');
          hint(box,'Updated '+date(r.measured)+' · Latest event '+date(r.last_event)+' · Refreshes every 15 seconds');
          title(box,'Inside now · 25 earliest arrivals');
          table(box,r.open,['user_id','check_in_time','entry_source','stale']);
          title(box,'Latest activity');
          table(box,r.recent,['received_at','user_id','action','source','code']);
        }
      }catch{if(epoch===generation)out.textContent='Occupancy unavailable. Retrying in 15 seconds.';}
      if(epoch===generation)timer=setTimeout(refresh,15000);
    }
    if(all)all.onchange=refresh;
    return refresh();
  }
  async function reports(){
    title(tools,'Attendance intelligence');
    const params=filters(true);
    async function load(){
      const r=await api('analytics',params());
      out.replaceChildren();const box=panel();
      metrics(box,{...r.totals,Peak_inside:r.peak?.members,Peak_arrivals:r.arrivals[0]?.arrivals});
      hint(box,'Peak recorded occupancy at '+date(r.peak?.instant)+'. Average and median minutes use confirmed complete visits only. Hours use South African time.');
      title(box,'Arrival heatmap');
      hint(box,'Counts by weekday and hour. Darker blue indicates more arrivals.');
      const heat=el(el(box,'div','','table-responsive mb-4'),'table','','table table-sm text-center');
      const top=el(heat,'tr');el(top,'th','Day');
      for(let h=0;h<24;h++)el(top,'th',h);
      const max=Math.max(1,...r.heat.map(x=>x.arrivals));
      ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].forEach((day,i)=>{
        const tr=el(heat,'tr');el(tr,'th',day);
        for(let h=0;h<24;h++){
          const n=r.heat.find(x=>x.day===i+1&&x.hour===h)?.arrivals||0;
          const cell=el(tr,'td',n);cell.style.minWidth='2rem';
          cell.style.backgroundColor='rgba(14,165,255,'+(0.75*n/max)+')';
        }
      });
      for(const [label,list] of Object.entries({Daily:r.days,Arrivals_by_hour:r.arrivals,Visit_duration:r.durations,Branches:r.branches,Access_methods_and_outcomes:r.methods,Denials:r.denials})){
        title(box,pretty(label));table(box,list,Object.keys(list[0]||{}));
      }
      title(box,'Recent engagement');
      hint(box,'Up to 50 members, least recent first. Rolling visit counts through today, independent of the report dates. A blank last visit means no recorded visit here.');
      table(box,r.engagement,Object.keys(r.engagement[0]||{}));
    }
    button(tools,'Calculate',load,'primary');await load();
  }
  async function policies(){
    title(tools,'Access rules');
    const bar=row(tools),plan=select(bar,'Membership plan',[['','All plans'],...options.plans.map(p=>[p.id,p.name])]);
    const global=can('consolidate')?toggle(bar,'Gym-wide'):null;
    const scope=()=>({plan_id:plan.value,global:!!global?.checked});
    async function load(){
      const selection=scope(),{rules:r,configured}=await api('policy',selection);
      out.replaceChildren();const box=panel();
      hint(box,(configured?'Saved rules. ':'No rules saved here. ')+'All applicable entry restrictions must pass. Use zero for unlimited visits. Equal opening and closing times allow all hours. Times use South African time.');
      const grid=el(box,'div','','access-grid mb-3');
      const inputs={requirePlan:toggle(grid,'Require a membership',r.requirePlan),billing:select(grid,'Overdue balance',['off','warn','deny'],r.billing)};
      for(const [k,label] of Object.entries({grace:'Expiry grace days',overdueDays:'Overdue threshold days',daily:'Daily visits',monthly:'Monthly visits',start:'Opens',end:'Closes',...(!selection.plan_id?{capacity:'Capacity',warn:'Busy %',critical:'Critical %',stale:'Stale after hours'}:{})})){
        inputs[k]=field(grid,label,r[k],typeof r[k]==='number'?'number':'time');
      }
      if(!selection.plan_id)inputs.self=toggle(grid,'Allow branch QR requests',r.self);
      const days=row(box),checks=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((d,i)=>toggle(days,d,r.days.includes(i)));
      button(box,'Save policy',async()=>{
        const rules={...r,days:checks.flatMap((n,i)=>n.checked?[i]:[])};
        for(const [k,n] of Object.entries(inputs))rules[k]=n.type==='checkbox'?n.checked:n.type==='number'?Number(n.value):n.value;
        if(!confirm('Apply these access rules?'))return;
        await api('policy',{...selection,rules,save:true});message('Access policy saved.','success');
      },'primary');
    }
    plan.onchange=()=>perform(load);if(global)global.onchange=()=>perform(load);await load();
  }
  async function readers(){
    title(tools,'Access points · signed gateway v1');
    hint(tools,'Use one device identity per access point. Events mode records externally authorised passage and flags policy discrepancies.');
    const bar=row(tools),name=field(bar,'Device name'),namespace=field(bar,'Namespace','local'),mode=select(bar,'Capability',['combined','events','authorize']),direction=select(bar,'Direction',['both','entry','exit']);
    async function save(action,id){
      if(!confirm('Confirm device action: '+action+'?'))return;
      const j=await api('devices',{action,id,name:name.value,namespace:namespace.value,mode:mode.value,direction:direction.value});
      await load();
      if(j.secret){
        const box=panel();title(box,'Copy once to your secure gateway');
        el(box,'p','Device '+j.id);el(box,'code',j.secret);button(box,'Hide',()=>box.remove());
      }
    }
    button(bar,'Register',()=>save('register'),'primary');
    async function load(){
      const list=await api('devices',{action:'list'});
      out.replaceChildren();
      table(panel(),list,['name','id','namespace','mode','direction','health','last_seen'],(td,d)=>{
        if(d.state==='revoked')return;
        for(const action of [d.state==='active'?'suspended':'active','rotate','revoked'])button(td,action,()=>save(action,d.id));
        button(td,'Edit',()=>{
          name.value=d.name;namespace.value=d.namespace;direction.value=d.direction;mode.value=d.mode;
          button(td,'Save settings',()=>save('edit',d.id));
        });
      });
    }
    button(bar,'Refresh health',load);await load();
  }
  function render(){
    stop();tools.replaceChildren();out.replaceChildren();message('');
    if(member)return digital();
    for(const btn of $('accessTabs').children)btn.className='btn '+(btn.textContent===tab.name?'btn-primary':'btn-outline-secondary');
    return tab.view();
  }
  perform(async()=>{
    options=await api('options');
    if(!options.branches.length){
      if(!member)message('No authorised branches. Ask the owner to assign branch access.','warning');
      return;
    }
    root.hidden=false;
    for(const branch of options.branches)site.add(new Option(branch.name,branch.id??''));
    site.onchange=()=>perform(render);
    if(!member){
      const add=(name,view)=>{
        const item={name,view};tab??=item;
        button($('accessTabs'),name,()=>{tab=item;return render();});
      };
      add('Reception',reception);add('History',log);
      if(smart()){
        add('Occupancy',occupancy);
        if(can('report'))add('Analytics',reports);
        if(can('policy'))add('Policies',policies);
      }
      if(can('devices')&&devices())add('Devices',readers);
    }
    await render();
  });
})();
