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

 let checkTimer=null;
 const scheduleCheck=()=>{
  if(checkTimer!==null)return;
  checkTimer=setTimeout(()=>{
   checkTimer=null;
   detector.observe(hasStopButton());
  },100);
 };

 document.addEventListener('click',e=>{
  const target=e.target;
  if(target&&typeof target.closest==='function'&&target.closest(api.STOP_SELECTOR)){
   detector.markCancelClick();
  }
 },true);

 const observer=new MutationObserver(scheduleCheck);
 if(document.documentElement){
  observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['data-testid','aria-label']});
 }

 detector.observe(hasStopButton());
 send({type:'tab_ping',tabKey,generating:detector.isGenerating()});

 const pingInterval=setInterval(()=>{
  detector.observe(hasStopButton());
  send({type:'tab_ping',tabKey,generating:detector.isGenerating()});
 },45000);

 window.addEventListener('pagehide',()=>{
  clearInterval(pingInterval);
  if(checkTimer!==null)clearTimeout(checkTimer);
  observer.disconnect();
  detector.dispose();
  send({type:'tab_bye',tabKey});
 });
})();
