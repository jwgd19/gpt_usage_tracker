export const DEFAULT_PORT=47821;
export const MAX_QUEUE=100;
export const MAX_BATCH=20;
export const TAB_TTL_MS=100000;
export const TOKEN_RE=/^[a-f0-9]{64}$/;

export function normalizeConfig(raw={}){
 const portNum=Number(raw.port??DEFAULT_PORT);
 const portOk=Number.isInteger(portNum)&&portNum>=1&&portNum<=65535;
 const token=typeof raw.token==='string'?raw.token.trim().toLowerCase():'';
 const tokenOk=TOKEN_RE.test(token);
 return {
  port:portOk?portNum:DEFAULT_PORT,
  token,
  portOk,
  tokenOk,
  valid:portOk&&tokenOk
 };
}

export function pruneTabs(tabsMap={},nowMs=Date.now(),ttlMs=TAB_TTL_MS){
 const tabs={};
 let activeTabs=0,generating=false,lost=0;
 for(const [key,info] of Object.entries(tabsMap||{})){
  if(!info||typeof info.lastSeen!=='number')continue;
  if(nowMs-info.lastSeen>ttlMs||nowMs<info.lastSeen){
   // Keep a tombstone until a ping, explicit departure or browser restart.
   tabs[key]={...info,generating:null};
   lost++;
   continue;
  }
  const gen=info.generating;
  if(gen==null)lost++;
  tabs[key]={...info,generating:gen};
  activeTabs++;
  if(gen)generating=true;
 }
 return {tabs,activeTabs,lost,generating:generating?true:lost?null:false};
}

export function configChanged(prev,next){
 if(!prev?.valid||!next?.valid)return true;
 return prev.port!==next.port||prev.token!==next.token;
}

export function enqueueBounded(queue=[],incoming=[],maxQueue=MAX_QUEUE){
 const list=Array.isArray(queue)?[...queue]:[];
 const seen=new Set(list.map(e=>e?.event_id).filter(Boolean));
 for(const ev of Array.isArray(incoming)?incoming:[incoming]){
  if(!ev||typeof ev.event_id!=='string'||seen.has(ev.event_id))continue;
  seen.add(ev.event_id);
  list.push(ev);
 }
 if(list.length>maxQueue){
  const dropped=list.length-maxQueue;
  return {queue:list.slice(dropped),dropped};
 }
 return {queue:list,dropped:0};
}

export function enqueueEvents(queue=[],incoming=[],maxQueue=MAX_QUEUE){
 return enqueueBounded(queue,incoming,maxQueue).queue;
}

export function buildHeartbeat({activeTabs=0,generating=false,extVersion='0.2.0',nowMs=Date.now(),id}){
 return {
  event_id:id||crypto.randomUUID(),
  kind:'heartbeat',
  client_at:Math.floor(nowMs),
  active_tabs:Math.max(0,Math.floor(activeTabs)),
  generating:generating==null?null:Boolean(generating),
  ext_version:extVersion
 };
}
