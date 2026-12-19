// Isolated world only. Never pass bridge configuration or credentials to the page.
(()=>{
 let current,revision=0;
 const listeners=new Set();
 function update(settings){
  if(!settings)return;
  current=settings;
  for(const fn of listeners)fn(settings);
 }
 function refresh(){
  const seq=++revision;
  chrome.runtime.sendMessage({type:'capture_settings'}).then(s=>{
   if(seq===revision)update(s);
  }).catch(()=>{});
 }
 chrome.runtime.onMessage.addListener(msg=>{
  if(msg?.type==='settings_changed')refresh();
 });
 window.addEventListener('pageshow',e=>{if(e.persisted)refresh()});
 globalThis.__trackerSettings={
  subscribe(fn){listeners.add(fn);if(current)fn(current)}
 };
 refresh();
})();
