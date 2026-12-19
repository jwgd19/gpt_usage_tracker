// Isolated world. The page receives only an ephemeral generation tag and mode.
(()=>{
 const origin='https://chatgpt.com';
 let current,generation,last=-Infinity;
 function announce(){
  if(current)window.postMessage({type:'gpttracker:mode',generation,enabled:current.enabled},origin);
 }
 globalThis.__trackerSettings.subscribe(s=>{
  current=s;
  generation=crypto.randomUUID();
  announce();
 });
 window.addEventListener('message',e=>{
  if(e.source!==window||e.origin!==origin)return;
  const msg=e.data;
  if(msg?.type==='gpttracker:ready'){announce();return}
  if(msg?.type!=='gpttracker:history'||!current?.enabled||msg.generation!==generation)return;
  if(!/^\/settings\/usage\/?$/.test(location.pathname)||performance.now()-last<500)return;
  last=performance.now();
  const {epoch,historyEpoch}=current;
  if(!Array.isArray(msg.payload?.periods)||msg.payload.periods.length>256)return;
  try{
   if(JSON.stringify(msg.payload).length>512*1024)return;
   chrome.runtime.sendMessage({type:'official_history',epoch,historyEpoch,payload:msg.payload}).catch(()=>{});
  }catch{/* malformed page message or unloaded extension */}
 });
})();
