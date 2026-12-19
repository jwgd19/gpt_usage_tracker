(function(){
 const api=globalThis.__gpttrackerDetector;
 if(!api)return;

 let tabKey=crypto.randomUUID(),epoch,blocked=false;
 const send=msg=>{
  try{
   const p=chrome.runtime.sendMessage({...msg,epoch});
   if(p&&typeof p.catch==='function')p.catch(()=>{});
  }catch{}
 };

 const hasStopButton=()=>Boolean(document.querySelector(api.STOP_SELECTOR));
 const makeDetector=()=>api.createDetector({
  tabKey,
  onEvent(event){
   send({type:'web_event',tabKey,event});
  }
 });

 let detector=makeDetector();
 function observe(){
  const stopping=hasStopButton();
  if(!stopping)blocked=false;
  if(!blocked)detector.observe(stopping);
 }
 function ping(){
  observe();
  send({type:'tab_ping',tabKey,generating:blocked?null:detector.isGenerating()});
 }
 let running=false;
 let checkTimer=null;
 let pingInterval=null;
 const scheduleCheck=()=>{
  if(!running||checkTimer!==null)return;
  checkTimer=setTimeout(()=>{
   checkTimer=null;
   if(running)observe();
  },100);
 };

 const observer=new MutationObserver(scheduleCheck);

 function start(){
  if(running)return;
  running=true;
  if(document.documentElement){
   observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['data-testid','aria-label']});
  }
  ping();
  pingInterval=setInterval(ping,45000);
 }

 function stop(){
  if(!running)return;
  running=false;
  if(pingInterval!==null){clearInterval(pingInterval);pingInterval=null}
  if(checkTimer!==null){clearTimeout(checkTimer);checkTimer=null}
  observer.disconnect();
 }

 document.addEventListener('click',e=>{
  const target=e.target;
  if(target&&typeof target.closest==='function'&&target.closest(api.STOP_SELECTOR)){
   detector.markCancelClick();
  }
 },true);

 window.addEventListener('pagehide',e=>{
  stop();
  if(e?.persisted)detector.reset();
  else detector.dispose();
  send({type:'tab_bye',tabKey});
 });

 window.addEventListener('pageshow',e=>{
  if(epoch!==undefined&&!running)start();
 });

 globalThis.__trackerSettings.subscribe(settings=>{
  if(epoch===settings.epoch)return;
  if(epoch!==undefined){
   blocked=detector.isGenerating()||hasStopButton();
   detector.reset();
   tabKey=crypto.randomUUID();
   detector=makeDetector();
  }
  epoch=settings.epoch;
  if(running)ping();
  else start();
 });
})();
