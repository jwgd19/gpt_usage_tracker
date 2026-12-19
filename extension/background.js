import {syncHistory,resetHistory} from './history-queue.mjs';
import {DEFAULT_PORT,MAX_BATCH,normalizeConfig,configChanged,pruneTabs,enqueueBounded,buildHeartbeat} from './logic.js';

const ALARM_NAME='gpttracker-heartbeat';
const EXT_VERSION=chrome.runtime.getManifest().version;
let lock=Promise.resolve();
const serialized=fn=>(lock=lock.then(fn,fn));

async function ensureAlarm(){
 const existing=await chrome.alarms.get(ALARM_NAME);
 if(!existing)chrome.alarms.create(ALARM_NAME,{periodInMinutes:1});
}

chrome.storage.local.setAccessLevel?.({accessLevel:'TRUSTED_CONTEXTS'});
async function captureSettings(){
 const {epoch='initial',historyEnabled=true,historyEpoch='initial',config}=await chrome.storage.local.get(['epoch','historyEnabled','historyEpoch','config']);
 return {epoch,historyEpoch,enabled:historyEnabled&&normalizeConfig(config||{}).valid};
}
async function notifyPages(){
 if(!chrome.tabs)return;
 const tabs=await chrome.tabs.query({url:['https://chatgpt.com/*','https://chat.openai.com/*']});
 for(const tab of tabs)chrome.tabs.sendMessage(tab.id,{type:'settings_changed'}).catch(()=>{});
}

async function getConfig(){
 const {config}=await chrome.storage.local.get('config');
 return normalizeConfig(config||{port:DEFAULT_PORT,token:''});
}

async function getStatus(){
 const {status}=await chrome.storage.local.get('status');
 return status||{state:'unconfigured',lastOkAt:null,lastHeartbeatAt:null,lastTabPingAt:null,lastError:null,activeTabs:0,queueSize:0,droppedCount:0};
}

async function saveStatus(patch){
 const cur=await getStatus();
 const next={...cur,...patch};
 await chrome.storage.local.set({status:next});
 return next;
}

async function getSessionState(){
 const {tabs,queue}=await chrome.storage.session.get(['tabs','queue']);
 return {tabs:tabs||{},queue:Array.isArray(queue)?queue:[]};
}

async function postEvents(url,token,events){
 return fetch(url,{
  method:'POST',redirect:'error',credentials:'omit',
  headers:{
   Authorization:`Bearer ${token}`,
   'Content-Type':'application/json'
  },
  body:JSON.stringify({events}),
  signal:AbortSignal.timeout(4000)
 });
}

async function isolateInvalidBatch(url,token,batch,restQueue,activeTabs){
 let dropped=0;
 let lastHeartbeatAt=null;
 let remaining=[...batch,...restQueue];
 for(let i=0;i<batch.length;i++){
  const single=batch[i];
  let res;
  try{
   res=await postEvents(url,token,[single]);
  }catch{
   return {queue:remaining,dropped,lastHeartbeatAt,state:'offline',lastError:'未连接到本机监测器（请确认 Start.cmd 已运行）'};
  }
  if(res.status===200){
   remaining=remaining.slice(1);
   if(single.kind==='heartbeat')lastHeartbeatAt=Date.now();
   continue;
  }
  if(res.status===401){
   return {queue:remaining,dropped,lastHeartbeatAt,state:'auth_error',lastError:'认证密钥无效，请核对 WebToken.cmd 后重新保存'};
  }
  if(res.status===503){
   return {queue:remaining,dropped,lastHeartbeatAt,state:'offline',lastError:'本地账本正忙，已保留队列稍后重试'};
  }
  if(res.status===400||res.status===413||res.status===415){
   remaining=remaining.slice(1);
   dropped++;
   continue;
  }
  return {queue:remaining,dropped,lastHeartbeatAt,state:'offline',lastError:`本地接收器暂时不可用（HTTP ${res.status}）`};
 }
 return {queue:remaining,dropped,lastHeartbeatAt,state:'connected',lastError:dropped?`已隔离 ${dropped} 条无效事件，其余已正常入库`:null,activeTabs};
}

const CHATGPT_ORIGIN_RE=/^https:\/\/(?:chatgpt\.com|chat\.openai\.com)(?:\/|$)/;
async function reconcileTabs(tabsMap,nowMs=Date.now()){
 const first=pruneTabs(tabsMap,nowMs);
 if(!first.lost||typeof chrome.tabs?.get!=='function')return first;
 let changed=false;
 for(const [key,info] of Object.entries(first.tabs)){
  if(info.generating!==null||!Number.isInteger(info.tabId))continue;
  try{
   const tab=await chrome.tabs.get(info.tabId);
   if(!tab||tab.discarded||(typeof tab.url==='string'&&!CHATGPT_ORIGIN_RE.test(tab.url))){
    delete first.tabs[key];
    changed=true;
   }
  }catch{
   delete first.tabs[key];
   changed=true;
  }
 }
 return changed?pruneTabs(first.tabs,nowMs):first;
}

async function flushQueue(){
 const cfg=await getConfig();
 const session=await getSessionState();
 const {tabs,activeTabs,lost}=await reconcileTabs(session.tabs,Date.now());
 let queue=session.queue;
 await chrome.storage.session.set({tabs});

 if(!cfg.valid){
  return saveStatus({state:'unconfigured',lastError:'请先填写本机认证密钥（双击 WebToken.cmd 查看）',activeTabs,lostTabs:lost,queueSize:queue.length});
 }
 if(!queue.length){
  return saveStatus({activeTabs,lostTabs:lost,queueSize:0});
 }

 const url=`http://127.0.0.1:${cfg.port}/v1/events`;
 for(let step=0;step<5&&queue.length>0;step++){
  const batch=queue.slice(0,MAX_BATCH);
  let res;
  try{
   res=await postEvents(url,cfg.token,batch);
  }catch{
   return saveStatus({state:'offline',lastError:'未连接到本机监测器（请确认 Start.cmd 已运行）',activeTabs,queueSize:queue.length});
  }
  if(res.status===200){
   const hadHeartbeat=batch.some(e=>e.kind==='heartbeat');
   queue=queue.slice(batch.length);
   await chrome.storage.session.set({queue});
   const now=Date.now();
   await saveStatus({
    state:'connected',
    lastOkAt:now,
    ...(hadHeartbeat?{lastHeartbeatAt:now}:{}),
    lastError:null,
    activeTabs,
    queueSize:queue.length
   });
   continue;
  }
  if(res.status===401){
   return saveStatus({state:'auth_error',lastError:'认证密钥无效，请核对 WebToken.cmd 后重新保存',activeTabs,queueSize:queue.length});
  }
  if(res.status===503){
   return saveStatus({state:'offline',lastError:'本地账本正忙，已保留队列稍后重试',activeTabs,queueSize:queue.length});
  }
  if(res.status===400||res.status===413||res.status===415){
   const rest=queue.slice(batch.length);
   const iso=await isolateInvalidBatch(url,cfg.token,batch,rest,activeTabs);
   queue=iso.queue;
   await chrome.storage.session.set({queue});
   const cur=await getStatus();
   await saveStatus({
    state:iso.state,
    ...(iso.state==='connected'?{lastOkAt:Date.now()}:{}),
    ...(iso.lastHeartbeatAt?{lastHeartbeatAt:iso.lastHeartbeatAt}:{}),
    lastError:iso.lastError,
    activeTabs,
    queueSize:queue.length,
    droppedCount:(cur.droppedCount||0)+iso.dropped
   });
   if(iso.state!=='connected')return getStatus();
   continue;
  }
  return saveStatus({state:'offline',lastError:`本地接收器暂时不可用（HTTP ${res.status}）`,activeTabs,queueSize:queue.length});
 }
 return getStatus();
}

async function sendHeartbeat(){
 const cfg=await getConfig();
 const now=Date.now();
 const session=await getSessionState();
 const {tabs,activeTabs,generating,lost}=await reconcileTabs(session.tabs,now);
 if(!cfg.valid){
  await chrome.storage.session.set({tabs,queue:[]});
  return saveStatus({state:'unconfigured',lastError:'请先填写本机认证密钥（双击 WebToken.cmd 查看）',activeTabs,queueSize:0});
 }
 const hb=buildHeartbeat({activeTabs,generating,extVersion:EXT_VERSION,nowMs:now});
 const beats=[hb];
 if(lost&&generating===true)beats.unshift(buildHeartbeat({activeTabs,generating:null,extVersion:EXT_VERSION,nowMs:now}));
 const {queue,dropped}=enqueueBounded(session.queue,beats);
 await saveStatus({lostTabs:lost});
 await chrome.storage.session.set({tabs,queue});
 if(dropped){
  const cur=await getStatus();
  await saveStatus({droppedCount:(cur.droppedCount||0)+dropped});
 }
 return flushQueue();
}

async function checkHealthAndSync(){
 const cfg=await getConfig();
 const session=await getSessionState();
 const {activeTabs}=await reconcileTabs(session.tabs,Date.now());
 if(!cfg.valid){
  return saveStatus({state:'unconfigured',lastError:'端口须为 1-65535，密钥须为 64 位十六进制字符',activeTabs,queueSize:session.queue.length});
 }
 try{
  const res=await fetch(`http://127.0.0.1:${cfg.port}/v1/health`,{
   method:'GET',redirect:'error',credentials:'omit',
   headers:{Authorization:`Bearer ${cfg.token}`},
   signal:AbortSignal.timeout(3000)
  });
  if(res.status===401){
   return saveStatus({state:'auth_error',lastError:'认证密钥无效，请核对 WebToken.cmd 后重新保存',activeTabs,queueSize:session.queue.length});
  }
  if(res.status!==200){
   return saveStatus({state:'offline',lastError:`本地接收器返回异常（HTTP ${res.status}）`,activeTabs,queueSize:session.queue.length});
  }
 }catch{
  return saveStatus({state:'offline',lastError:'未连接到本机监测器（请确认 Start.cmd 已运行）',activeTabs,queueSize:session.queue.length});
 }
 return sendHeartbeat();
}

chrome.runtime.onInstalled.addListener(()=>{
 serialized(async()=>{
  await ensureAlarm();
  await sendHeartbeat();
 });
});

chrome.runtime.onStartup.addListener(()=>{
 serialized(async()=>{
  await ensureAlarm();
  await sendHeartbeat();
 });
});

chrome.alarms.onAlarm.addListener(alarm=>{
 if(alarm.name!==ALARM_NAME)return;
 serialized(()=>sendHeartbeat());
 syncHistory();
});

chrome.tabs?.onRemoved.addListener(id=>serialized(async()=>{
 const {tabs}=await getSessionState();
 for(const key in tabs)if(tabs[key].tabId===id)delete tabs[key];
 await chrome.storage.session.set({tabs});
}));

chrome.tabs?.onUpdated?.addListener((id,change)=>{
 if(change?.discarded!==true)return;
 serialized(async()=>{
  const {tabs}=await getSessionState();
  let changed=false;
  for(const key in tabs)if(tabs[key].tabId===id){delete tabs[key];changed=true}
  if(changed)await chrome.storage.session.set({tabs});
 });
});

chrome.runtime.onMessage.addListener((msg,sender,sendResponse)=>{
 if(!msg||typeof msg!=='object')return false;
 if(msg.type==='official_history'){
  if(sender.tab&&sender.frameId===0&&/^https:\/\/chatgpt\.com\/settings\/usage\/?(?:[?#]|$)/.test(sender.url||'')){
   syncHistory(msg).then(()=>sendResponse({ok:true}),()=>sendResponse({ok:false}));
   return true;
  }
  return false;
 }
 if(msg.type==='capture_settings'){
  captureSettings().then(sendResponse);
  return true;
 }
 if(sender.tab&&['get_state','save_config','ping_now','set_history'].includes(msg.type))return false;
 const forCurrentPage=fn=>serialized(async()=>{
  const settings=await captureSettings();
  if(msg.epoch===settings.epoch)await fn();
  else if(sender.tab)chrome.tabs.sendMessage(sender.tab.id,{type:'settings_changed'}).catch(()=>{});
 });
 if(msg.type==='tab_ping'&&typeof msg.tabKey==='string'){
  forCurrentPage(async()=>{
   const now=Date.now();
   const session=await getSessionState();
   const {tabs}=pruneTabs(session.tabs,now);
   tabs[msg.tabKey]={lastSeen:now,tabId:sender.tab?.id,generating:msg.generating??null};
   const summary=await reconcileTabs(tabs,now);
   await chrome.storage.session.set({tabs:summary.tabs});
   await saveStatus({activeTabs:summary.activeTabs,lostTabs:summary.lost,lastTabPingAt:now});
  });
  return false;
 }
 if(msg.type==='tab_bye'&&typeof msg.tabKey==='string'){
  forCurrentPage(async()=>{
   const now=Date.now();
   const session=await getSessionState();
   delete session.tabs[msg.tabKey];
   const summary=await reconcileTabs(session.tabs,now);
   await chrome.storage.session.set({tabs:summary.tabs});
   await saveStatus({activeTabs:summary.activeTabs,lostTabs:summary.lost});
  });
  return false;
 }
 if(msg.type==='web_event'&&msg.event&&typeof msg.tabKey==='string'){
  forCurrentPage(async()=>{
   const cfg=await getConfig();
   const now=Date.now();
   const session=await getSessionState();
   const {tabs}=pruneTabs(session.tabs,now);
   tabs[msg.tabKey]={lastSeen:now,tabId:sender.tab?.id,generating:msg.event.kind==='gen_start'};
   const summary=await reconcileTabs(tabs,now);
   if(!cfg.valid){
    await chrome.storage.session.set({tabs:summary.tabs,queue:[]});
    await saveStatus({state:'unconfigured',activeTabs:summary.activeTabs,lostTabs:summary.lost,queueSize:0,lastTabPingAt:now});
    return;
   }
   const {queue,dropped}=enqueueBounded(session.queue,[{...msg.event,ext_version:EXT_VERSION}]);
   await chrome.storage.session.set({tabs:summary.tabs,queue});
   if(dropped){
    const cur=await getStatus();
    await saveStatus({droppedCount:(cur.droppedCount||0)+dropped,lastTabPingAt:now});
   }
   await flushQueue();
  });
  return false;
 }
 if(msg.type==='set_history'&&typeof msg.enabled==='boolean'){
  serialized(async()=>{
   await chrome.storage.local.set({historyEnabled:msg.enabled,historyEpoch:crypto.randomUUID()});
   await resetHistory(false);
   await notifyPages();
   return {ok:true};
  }).then(sendResponse);
  return true;
 }
 if(msg.type==='get_state'){
  serialized(async()=>{
   await ensureAlarm();
   const cfg=await getConfig();
   const session=await getSessionState();
   const {tabs,activeTabs,lost}=await reconcileTabs(session.tabs,Date.now());
   await chrome.storage.session.set({tabs});
   const status=await saveStatus({activeTabs,lostTabs:lost,queueSize:session.queue.length});
   const {historyEnabled=true,historyStatus={}}=await chrome.storage.local.get(['historyEnabled','historyStatus']);
   const {historyQueue=[]}=await chrome.storage.session.get('historyQueue');
   return {config:{port:cfg.port,token:cfg.token},status,historyEnabled,historyStatus:{...historyStatus,queued:historyQueue.length}};
  }).then(sendResponse);
  return true;
 }
 if(msg.type==='save_config'){
  serialized(async()=>{
   await ensureAlarm();
   const prevCfg=await getConfig();
   const cfg=normalizeConfig(msg.config||{});
   if(!cfg.portOk){
    return {ok:false,error:'端口必须是 1 到 65535 之间的整数',status:await getStatus()};
   }
   if(!cfg.tokenOk){
    return {ok:false,error:'密钥格式不对（应为 64 位小写十六进制字符）',status:await getStatus()};
   }
   const changed=configChanged(prevCfg,cfg);
   if(changed)await chrome.storage.session.set({tabs:{},queue:[],historyQueue:[]});
   await chrome.storage.local.set({config:{port:cfg.port,token:cfg.token},...(changed?{epoch:crypto.randomUUID()}: {})});
   if(changed){
    await resetHistory(true);
    await notifyPages();
    await saveStatus({lastOkAt:null,lastHeartbeatAt:null,lastTabPingAt:null,activeTabs:0,lostTabs:0,queueSize:0,droppedCount:0,lastError:null});
   }
   const status=await checkHealthAndSync();
   return {ok:status.state==='connected',error:status.lastError,status};
  }).then(sendResponse);
  return true;
 }
 if(msg.type==='ping_now'){
  serialized(async()=>{
   await ensureAlarm();
   const status=await checkHealthAndSync();
   syncHistory();
   return {ok:status.state==='connected',status};
  }).then(sendResponse);
  return true;
 }
 return false;
});

ensureAlarm();
