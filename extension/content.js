(function(){
 const api=globalThis.__gpttrackerDetector;
 if(!api)return;

 const tabKey=crypto.randomUUID();
 const send=msg=>{
  try{
   const p=chrome.runtime.sendMessage(msg);
   if(p&&typeof p.catch==='function')p.catch(()=>{});
  }catch{}
 };

 const hasStopButton=()=>Boolean(document.querySelector(api.STOP_SELECTOR));
 const detector=api.createDetector({
  tabKey,
  onEvent(event){
   send({type:'web_event',tabKey,event});
  }
 });

 let running=false;
 let checkTimer=null;
 let pingInterval=null;
 const scheduleCheck=()=>{
  if(!running||checkTimer!==null)return;
  checkTimer=setTimeout(()=>{
   checkTimer=null;
   if(running)detector.observe(hasStopButton());
  },100);
 };

 const observer=new MutationObserver(scheduleCheck);

 function start(){
  if(running)return;
  running=true;
  if(document.documentElement){
   observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['data-testid','aria-label']});
  }
  detector.observe(hasStopButton());
  send({type:'tab_ping',tabKey,generating:detector.isGenerating()});
  pingInterval=setInterval(()=>{
   detector.observe(hasStopButton());
   send({type:'tab_ping',tabKey,generating:detector.isGenerating()});
  },45000);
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
  if(e?.persisted||!running)start();
 });

 start();
})();
