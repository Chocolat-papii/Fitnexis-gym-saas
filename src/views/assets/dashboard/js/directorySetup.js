document.addEventListener('DOMContentLoaded',()=>{
  if(location.hash==='#add')document.querySelector('#openAddMember')?.click();
  const skip=document.querySelector('#skipDirectory');
  if(!skip)return;
  const panel=skip.closest('details');
  if(sessionStorage.getItem('directoryLater'))panel.open=false;
  skip.onclick=()=>{panel.open=false;sessionStorage.setItem('directoryLater','1');};
});
