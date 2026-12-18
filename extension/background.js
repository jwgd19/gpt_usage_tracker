import {DEFAULT_PORT,MAX_BATCH,normalizeConfig,pruneTabs,enqueueEvents,buildHeartbeat} from './logic.js';

const ALARM_NAME='gpttracker-heartbeat';
const EXT_VERSION=chrome.runtime.getManifest().version;
let lock=Promise.resolve();
const serialized=fn=>(lock=lock.then(fn,fn));

async function ensureAlarm(){
 const existing=await chrome.alarms.get(ALARM_NAME);
 if(!existing)chrome.alarms.create(ALARM_NAME,{periodInMinutes:1});
}

async function getConfig(){
 const {config}=await chrome.storage.local.get('config');
 return normalizeConfig(config||{port:DEFAULT_PORT,token:''});
}

async function getStatus(){
 const {status}=await chrome.storage.local.get('status');
 return status||{state:'unconfigured',lastOkAt:null,lastHeartbeatAt:null,lastError:null,activeTabs:0,queueSize:0};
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

async function flushQueue(){
 const cfg=await getConfig();
 const session=await getSessionState();
 const {tabs,activeTabs}=pruneTabs(session.tabs,Date.now());
 let queue=session.queue;
 await chrome.storage.session.set({tabs});

 if(!cfg.valid){
  return saveStatus({state:'unconfigured',lastError:'请先填写本机认证密钥（双击 WebToken.cmd 查看）',activeTabs,queueSize:queue.length});
 }
 if(!queue.length){
  return saveStatus({activeTabs,queueSize:0});
 }

 const url=`http://127.0.0.1:${cfg.port}/v1/events`;
 for(let step=0;step<5&&queue.length>0;step++){
  const batch=queue.slice(0,MAX_BATCH);
  let res;
  try{
   res=await fetch(url,{
    method:'POST',
    headers:{
     Authorization:`Bearer ${cfg.token}`,
     'Content-Type':'application/json'
    },
    body:JSON.stringify({events:batch}),
    signal:AbortSignal.timeout(4000)
   });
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
  if(res.status===400||res.status===413||res.status===415){
   queue=queue.slice(batch.length);
   await chrome.storage.session.set({queue});
   return saveStatus({state:'offline',lastError:`本地接收器拒绝了事件（HTTP ${res.status}）`,activeTabs,queueSize:queue.length});
  }
  return saveStatus({state:'offline',lastError:`本地接收器暂时不可用（HTTP ${res.status}）`,activeTabs,queueSize:queue.length});
 }
 return getStatus();
}

async function sendHeartbeat(){
 const now=Date.now();
 const session=await getSessionState();
 const {tabs,activeTabs,generating}=pruneTabs(session.tabs,now);
 const hb=buildHeartbeat({activeTabs,generating,extVersion:EXT_VERSION,nowMs:now});
 const queue=enqueueEvents(session.queue,[hb]);
 await chrome.storage.session.set({tabs,queue});
 return flushQueue();
}

async function checkHealthAndSync(){
 const cfg=await getConfig();
 const session=await getSessionState();
 const {activeTabs}=pruneTabs(session.tabs,Date.now());
 if(!cfg.valid){
  return saveStatus({state:'unconfigured',lastError:'端口须为 1-65535，密钥须为 64 位十六进制字符',activeTabs,queueSize:session.queue.length});
 }
 try{
  const res=await fetch(`http://127.0.0.1:${cfg.port}/v1/health`,{
   method:'GET',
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
});

chrome.runtime.onMessage.addListener((msg,_sender,sendResponse)=>{
 if(!msg||typeof msg!=='object')return false;
 if(msg.type==='tab_ping'&&typeof msg.tabKey==='string'){
  serialized(async()=>{
   const now=Date.now();
   const session=await getSessionState();
   const {tabs}=pruneTabs(session.tabs,now);
   tabs[msg.tabKey]={lastSeen:now,generating:Boolean(msg.generating)};
   await chrome.storage.session.set({tabs});
  });
  return false;
 }
 if(msg.type==='tab_bye'&&typeof msg.tabKey==='string'){
  serialized(async()=>{
   const session=await getSessionState();
   delete session.tabs[msg.tabKey];
   await chrome.storage.session.set({tabs:session.tabs});
  });
  return false;
 }
 if(msg.type==='web_event'&&msg.event&&typeof msg.tabKey==='string'){
  serialized(async()=>{
   const now=Date.now();
   const session=await getSessionState();
   const {tabs}=pruneTabs(session.tabs,now);
   tabs[msg.tabKey]={lastSeen:now,generating:msg.event.kind==='gen_start'};
   const queue=enqueueEvents(session.queue,[{...msg.event,ext_version:EXT_VERSION}]);
   await chrome.storage.session.set({tabs,queue});
   await flushQueue();
  });
  return false;
 }
 if(msg.type==='get_state'){
  serialized(async()=>{
   await ensureAlarm();
   const cfg=await getConfig();
   const session=await getSessionState();
   const {activeTabs}=pruneTabs(session.tabs,Date.now());
   const status=await saveStatus({activeTabs,queueSize:session.queue.length});
   return {config:{port:cfg.port,token:cfg.token},status};
  }).then(sendResponse);
  return true;
 }
 if(msg.type==='save_config'){
  serialized(async()=>{
   await ensureAlarm();
   const cfg=normalizeConfig(msg.config||{});
   if(!cfg.portOk){
    return {ok:false,error:'端口必须是 1 到 65535 之间的整数',status:await getStatus()};
   }
   if(!cfg.tokenOk){
    return {ok:false,error:'密钥格式不对（应为 64 位小写十六进制字符）',status:await getStatus()};
   }
   await chrome.storage.local.set({config:{port:cfg.port,token:cfg.token}});
   const status=await checkHealthAndSync();
   return {ok:status.state==='connected',error:status.lastError,status};
  }).then(sendResponse);
  return true;
 }
 if(msg.type==='ping_now'){
  serialized(async()=>{
   await ensureAlarm();
   const status=await checkHealthAndSync();
   return {ok:status.state==='connected',status};
  }).then(sendResponse);
  return true;
 }
 return false;
});

ensureAlarm();
