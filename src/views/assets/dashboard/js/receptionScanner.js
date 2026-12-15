(()=>{
  const $=id=>document.getElementById(id);
  const modal=$('scanStation'),video=$('stationVideo'),result=$('stationResult'),usb=$('stationUSB');
  const sound=$('stationSound'),direction=$('stationAction'),hint=$('stationHint');
  let session,media,audio,loop,reset;
  const readable=s=>String(s).toLowerCase().replaceAll('_',' ');
  function line(tag,text){
    const node=document.createElement(tag);node.textContent=text;result.append(node);
  }
  function ready(){
    result.replaceChildren();result.dataset.state='ready';
    line('h3','Ready to scan');
    line('p',direction.selectedOptions[0].text);
  }
  function tone(ok){
    if(!sound.checked||!audio)return;
    const oscillator=audio.createOscillator(),gain=audio.createGain();
    oscillator.connect(gain);gain.connect(audio.destination);
    oscillator.frequency.value=ok?780:220;
    gain.gain.setValueAtTime(.08,audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(.001,audio.currentTime+.24);
    oscillator.start();oscillator.stop(audio.currentTime+.25);
  }
  sound.onchange=()=>{
    if(sound.checked){
      if(!window.AudioContext){sound.checked=false;hint.textContent='Audio unavailable.';return;}
      audio??=new AudioContext();audio.resume().catch(()=>{sound.checked=false;});
    }
    usb.focus();
  };
  function show(j){
    const ok=j.recorded||j.code==='ACCESS_GRANTED';
    result.replaceChildren();result.dataset.state=ok?'success':'denied';
    const u=j.member;
    if(u?.profile_picture){
      const img=document.createElement('img');img.alt='Member photo';img.src=u.profile_picture;
      img.onerror=()=>img.remove();result.append(img);
    }
    line('h3',({ENTRY_CONFIRMED:'Checked in',EXIT_CONFIRMED:'Checked out',ACCESS_GRANTED:'Eligible · no entry recorded',DUPLICATE_ENTRY:'Already inside',NO_OPEN_VISIT:'No open visit'})[j.code]||'Access denied');
    if(!ok)line('p',readable(j.code));
    if(u){
      line('strong',u.firstname+' '+u.lastname+' · #'+u.id);
      line('p',[u.plan||'No plan',u.membership_status||u.status,u.end_date?'Ends '+u.end_date:''].filter(Boolean).join(' · '));
    }
    if(j.warnings?.length)line('p',j.warnings.map(readable).join(' · '));
    tone(ok);
  }
  async function submit(state,value){
    if(session!==state||!value||state.busy)return;
    const now=performance.now();
    if(state.last===value&&now-state.at<3000)return;
    state.last=value;state.at=now;state.busy=true;direction.disabled=true;
    clearTimeout(reset);result.dataset.state='ready';result.textContent='Checking…';
    try{
      const response=await state.scan(value,direction.value);
      if(session===state)show(response);
    }catch(e){
      if(session===state){
        result.dataset.state='denied';result.textContent='Scan unconfirmed. '+e.message+' Check history before retrying.';
        tone(false);
      }
    }finally{
      state.busy=false;
      if(session===state){
        direction.disabled=false;
        reset=setTimeout(ready,5500);
      }
    }
  }
  async function startCamera(state){
    let stream;
    try{
      if(!navigator.mediaDevices?.getUserMedia||!window.BarcodeDetector)throw Error();
      const detector=new BarcodeDetector({formats:['qr_code']});
      stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'},audio:false});
      if(session!==state){stream.getTracks().forEach(t=>t.stop());return;}
      media=stream;video.srcObject=stream;await video.play();
      if(session!==state)return;
      hint.textContent='Present one QR at a time. Remove it before the next scan.';
      let visible=null;
      async function detect(){
        if(session!==state)return;
        try{
          const codes=await detector.detect(video);
          if(session!==state)return;
          if(!codes.length)visible=null;
          if(codes.length===1&&!state.busy&&codes[0].rawValue!==visible){
            visible=codes[0].rawValue;await submit(state,visible);
          }
          if(session===state)loop=setTimeout(detect,200);
        }catch{fallback();}
      }
      detect();
    }catch{fallback();}
    function fallback(){
      stream?.getTracks().forEach(t=>t.stop());
      if(session!==state)return;
      video.parentElement.hidden=true;
      hint.textContent='Camera unavailable. Check camera permissions, use a USB scanner, or close to search manually.';
    }
  }
  function close(){
    session=null;clearTimeout(loop);clearTimeout(reset);
    media?.getTracks().forEach(t=>t.stop());media=null;video.srcObject=null;
    usb.value='';result.replaceChildren();
    if(document.fullscreenElement===document.documentElement)document.exitFullscreen().catch(()=>{});
    if(modal.open)modal.close();
  }
  $('stationClose').onclick=close;
  modal.oncancel=close;
  window.addEventListener('pagehide',close);
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&modal.open)close();});
  window.openReceptionScanner=({branch,action,scan})=>{
    session={scan};direction.disabled=false;direction.value=action;
    $('stationBranch').textContent=branch;
    hint.textContent='Starting camera…';video.parentElement.hidden=false;
    direction.onchange=()=>{ready();usb.focus();};
    usb.onkeydown=e=>{
      if(e.key==='Enter'&&session){
        e.preventDefault();const value=usb.value.trim();usb.value='';submit(session,value);
      }
    };
    document.documentElement.requestFullscreen?.().catch(()=>{});
    ready();modal.showModal();usb.focus();startCamera(session);
  };
})();
