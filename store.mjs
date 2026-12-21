import {OFFICIAL_SQL,exportHistory} from './official.mjs';
import {DatabaseSync} from 'node:sqlite';
import {zstdDecompressSync} from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export const day=86400000;
export const SCHEMA_VERSION=3;
export const HEARTBEAT_TIMEOUT_MS=150000;
export const LIVE_HEARTBEAT_LAG_MS=15000;
const MAX_CLOCK_AHEAD_MS=30000;
const MAX_REPLAY_LAG_MS=30*60000;
const COSTS_VIEW_SQL=`CREATE VIEW costs AS SELECT *,input>272000 AS long_context,
 CASE WHEN model IN ('gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol') AND cached IS NOT NULL AND coalesce(cache_write,0)=0 AND quality!='aggregate' THEN
 round(((8*(input-cached)+0.4*cached)*(CASE WHEN input>272000 THEN 2 ELSE 1 END)
 +output*(CASE WHEN input>272000 THEN 60 ELSE 40 END))*(CASE WHEN model='gpt-6.2-sol' THEN 0.25 ELSE 1 END)/1000000.0,8) END AS standard_usd,
 CASE WHEN model IN ('gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol') THEN 'standard-2026-12-17' END AS price_version,
 round(100.0*cached/nullif(input,0),3) AS cache_pct,round(100.0*reasoning/nullif(output,0),3) AS reasoning_pct FROM usage`;

export function open(file){
 const db=new DatabaseSync(file);
 db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
 if(db.prepare('PRAGMA user_version').get().user_version<SCHEMA_VERSION){
  transaction(db,()=>{
   if(db.prepare('PRAGMA user_version').get().user_version>=SCHEMA_VERSION)return;
   db.exec(`CREATE TABLE IF NOT EXISTS samples(at INTEGER,source TEXT,plan TEXT,minutes INTEGER,used REAL,reset INTEGER,PRIMARY KEY(at,source,minutes));
   CREATE TABLE IF NOT EXISTS usage(at INTEGER,session TEXT,position INTEGER,model TEXT,effort TEXT,speed TEXT,version TEXT,context_limit INTEGER,input INTEGER,cached INTEGER,output INTEGER,reasoning INTEGER,cache_write INTEGER,quality TEXT,PRIMARY KEY(session,position));
   CREATE INDEX IF NOT EXISTS usage_time ON usage(at);
   CREATE TABLE IF NOT EXISTS cursors(session TEXT PRIMARY KEY,offset INTEGER,state TEXT,mtime REAL);
   CREATE TABLE IF NOT EXISTS health(at INTEGER,kind TEXT);
   CREATE INDEX IF NOT EXISTS health_time ON health(at);
   CREATE TABLE IF NOT EXISTS control(id INTEGER PRIMARY KEY,pid INTEGER,beat INTEGER,stop INTEGER,next INTEGER);
   CREATE TABLE IF NOT EXISTS web_events(event_id TEXT PRIMARY KEY,at INTEGER,client_at INTEGER,kind TEXT,tab_key TEXT,run_id TEXT,active_tabs INTEGER,generating INTEGER,ext_version TEXT);
   CREATE INDEX IF NOT EXISTS web_events_time ON web_events(at);
   CREATE INDEX IF NOT EXISTS web_events_run ON web_events(run_id,kind);
   ${OFFICIAL_SQL}
   DROP VIEW IF EXISTS costs;
   ${COSTS_VIEW_SQL};
   PRAGMA user_version=${SCHEMA_VERSION};`);
  });
 }
 return db;
}
export function transaction(db,fn){
 db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}
}
export function readTransaction(db,fn){
 db.exec('BEGIN DEFERRED');try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}
}
export function sample(db,source,{at,plan,windows}){
 const insert=db.prepare('INSERT OR IGNORE INTO samples VALUES(?,?,?,?,?,?)');
 for(const [min,pct,reset] of windows){
  if(Number.isFinite(at)&&Number.isInteger(min)&&min>0&&Number.isFinite(pct)&&pct>=0&&pct<=100)
   insert.run(at,source,plan??null,min,pct,Number.isFinite(reset)?reset:null);
 }
}
export function classify(prev,s){
 if(!prev)return 'first';
 if(prev.plan!==s.plan)return 'plan_change';
 if(!prev.reset||!s.reset)return 'unknown_reset';
 if(Math.abs(prev.reset-s.reset)>5)return s.at<prev.reset*1000-5000?'early_change':'new_window';
 if(prev.at>=s.at || s.at>=s.reset*1000)return 'uncertain';
 if(s.used<prev.used)return 'recovery';
 if(s.at-prev.at>35*60000)return 'gap';
 return 'same_window';
}
function safe(x){return typeof x==='string'&&/^[a-z0-9._:+-]{1,80}$/i.test(x)?x:null}
const WEB_FIELDS=new Set(['event_id','kind','tab_key','run_id','client_at','active_tabs','generating','ext_version']);
const WEB_KINDS=new Set(['gen_start','gen_end','gen_cancel','heartbeat']);
const WEB_ID=/^[a-z0-9_-]{8,64}$/i;
const WEB_KEY=/^[a-z0-9_-]{4,64}$/i;
function badWeb(code){const e=new Error(code);e.code=code;e.isValidation=true;return e}
export function validateWebEvent(input){
 if(!input||typeof input!=='object'||Array.isArray(input))throw badWeb('invalid_payload');
 for(const k of Object.keys(input))if(!WEB_FIELDS.has(k))throw badWeb('unknown_field');
 if(typeof input.event_id!=='string'||!WEB_ID.test(input.event_id))throw badWeb('invalid_event_id');
 if(typeof input.kind!=='string'||!WEB_KINDS.has(input.kind))throw badWeb('invalid_kind');
 let client_at=null;
 if(input.client_at!=null){
  if(!Number.isSafeInteger(input.client_at)||input.client_at<1577836800000||input.client_at>4102444800000)throw badWeb('invalid_client_at');
  client_at=input.client_at;
 }
 let ext_version=null;
 if(input.ext_version!=null){
  ext_version=safe(input.ext_version);
  if(!ext_version)throw badWeb('invalid_ext_version');
 }
 let tab_key=null,run_id=null,active_tabs=null,generating=null;
 if(input.kind==='heartbeat'){
  if(input.tab_key!=null){
   if(typeof input.tab_key!=='string'||!WEB_KEY.test(input.tab_key))throw badWeb('invalid_tab_key');
   tab_key=input.tab_key;
  }
  if(input.run_id!=null)throw badWeb('invalid_run_id');
  if(input.active_tabs!=null){
   if(!Number.isSafeInteger(input.active_tabs)||input.active_tabs<0||input.active_tabs>1000)throw badWeb('invalid_active_tabs');
   active_tabs=input.active_tabs;
  }
  if(input.generating!=null){
   if(typeof input.generating==='boolean')generating=input.generating?1:0;
   else if(input.generating===0||input.generating===1)generating=input.generating;
   else throw badWeb('invalid_generating');
  }
 }else{
  if(typeof input.tab_key!=='string'||!WEB_KEY.test(input.tab_key))throw badWeb('invalid_tab_key');
  if(typeof input.run_id!=='string'||!WEB_KEY.test(input.run_id))throw badWeb('invalid_run_id');
  if(input.active_tabs!=null)throw badWeb('invalid_active_tabs');
  if(input.generating!=null)throw badWeb('invalid_generating');
  tab_key=input.tab_key;run_id=input.run_id;
 }
 return {event_id:input.event_id,kind:input.kind,client_at,tab_key,run_id,active_tabs,generating,ext_version};
}
export function recordWebEvent(db,input,nowMs=Date.now()){
 const ev=validateWebEvent(input);
 const at=Math.floor(nowMs);
 if(!Number.isFinite(at))throw badWeb('invalid_time');
 if(db.prepare('SELECT 1 FROM web_events WHERE event_id=?').get(ev.event_id))
  return {accepted:false,duplicate:true,reason:'duplicate_event_id'};
 if(ev.kind==='gen_start'&&db.prepare("SELECT 1 FROM web_events WHERE run_id=? AND kind='gen_start' LIMIT 1").get(ev.run_id))
  return {accepted:false,duplicate:true,reason:'duplicate_run_start'};
 if((ev.kind==='gen_end'||ev.kind==='gen_cancel')&&db.prepare("SELECT 1 FROM web_events WHERE run_id=? AND kind IN ('gen_end','gen_cancel') LIMIT 1").get(ev.run_id))
  return {accepted:false,duplicate:true,reason:'duplicate_run_finish'};
 db.prepare('INSERT INTO web_events VALUES(?,?,?,?,?,?,?,?,?)').run(ev.event_id,at,ev.client_at,ev.kind,ev.tab_key,ev.run_id,ev.active_tabs,ev.generating,ev.ext_version);
 return {accepted:true,duplicate:false};
}
function upperBound(arr,target,pick=x=>x){
 let lo=0,hi=arr.length;
 while(lo<hi){const mid=(lo+hi)>>1;if(pick(arr[mid])<=target)lo=mid+1;else hi=mid}
 return lo;
}
export function createWebClassifier(events,healthEvents=[],timeoutMs=HEARTBEAT_TIMEOUT_MS){
 const discontinuities=[];
 for(const h of healthEvents){
  if((h.kind==='clock_gap'||h.kind==='stop'||h.kind==='previous_exit_unclean')&&Number.isFinite(h.at))
   discontinuities.push(h.at);
 }
 const activityTimes=[];
 const liveBeats=[];
 const runMap=new Map();
 const finishes=[];
 for(const e of events){
  if(!Number.isFinite(e?.at))continue;
  const hasClient=Number.isFinite(e.client_at);
  const lag=hasClient?e.at-e.client_at:0;
  const clockSkew=hasClient&&(lag<-MAX_CLOCK_AHEAD_MS||lag>MAX_REPLAY_LAG_MS);
  const delayed=hasClient&&lag>LIVE_HEARTBEAT_LAG_MS&&lag<=MAX_REPLAY_LAG_MS;
  const effAt=hasClient&&!clockSkew?e.client_at:e.at;
  if(clockSkew){
   discontinuities.push(e.at);
   discontinuities.push(e.client_at);
   continue;
  }else if(delayed){
   discontinuities.push(e.client_at);
  }
  if(e.kind==='heartbeat'){
   if(e.generating==null)discontinuities.push(effAt);
   if(e.generating===1)activityTimes.push(effAt);
   if(!delayed&&(e.generating===0||e.generating===1)){
    liveBeats.push({t:effAt,generating:e.generating});
   }
  }else if(e.kind==='gen_start'||e.kind==='gen_end'||e.kind==='gen_cancel'){
   activityTimes.push(effAt);
   if(e.run_id){
    const r=runMap.get(e.run_id)??{start:null,finish:null};
    if(e.kind==='gen_start')r.start=r.start===null?effAt:Math.min(r.start,effAt);
    else{
     finishes.push(effAt);
     r.finish=r.finish===null?effAt:Math.max(r.finish,effAt);
    }
    runMap.set(e.run_id,r);
   }
  }
 }
 discontinuities.sort((a,b)=>a-b);
 activityTimes.sort((a,b)=>a-b);
 liveBeats.sort((a,b)=>a.t-b.t);
 const liveIdleTimes=liveBeats.filter(b=>b.generating===0).map(b=>b.t);
 finishes.sort((a,b)=>a-b);
 // Precompute the farthest confirmed and possible end at each start.
 // Prefix maxima avoid rescanning years of finished runs per sample.
 const runs=[];
 for(const {start,finish} of runMap.values()){
  if(start===null)continue;
  const until=finish??liveIdleTimes[upperBound(liveIdleTimes,start)]??Infinity;
  const interruption=discontinuities[upperBound(discontinuities,start)]??Infinity;
  const activeUntil=Math.min(until,interruption,finish===null?start+timeoutMs+1:Infinity);
  runs.push({start,until,activeUntil});
 }
 runs.sort((a,b)=>a.start-b.start);
 for(let i=1;i<runs.length;i++){
  runs[i].until=Math.max(runs[i].until,runs[i-1].until);
  runs[i].activeUntil=Math.max(runs[i].activeUntil,runs[i-1].activeUntil);
 }
 const hasInRange=(arr,loExclusive,hiInclusive)=>{
  const idx=upperBound(arr,loExclusive);
  return idx<arr.length&&arr[idx]<=hiInclusive;
 };
 const lastAtOrBefore=(arr,target,pick=x=>x)=>{
  const idx=upperBound(arr,target,pick)-1;
  return idx>=0?arr[idx]:null;
 };
 return {
  // Heartbeat coverage is independent of observed generation. A live beat
  // covers at most timeoutMs, never through a known discontinuity.
  coverage(start,end){
   const spans=[];
   for(let i=Math.max(0,upperBound(liveBeats,start,b=>b.t)-1);i<liveBeats.length;i++){
    const t=liveBeats[i].t;
    if(t>=end)break;
    if(lastAtOrBefore(discontinuities,t)===t)continue;
    const a=Math.max(start,t),b=Math.min(end,t+timeoutMs,discontinuities[upperBound(discontinuities,t)]??Infinity);
    if(b<=a)continue;
    const prev=spans.at(-1);
    if(prev&&prev[1]>=a)prev[1]=Math.max(prev[1],b);
    else spans.push([a,b]);
   }
   return spans;
  },
  classify(startAt,endAt){
   if(!Number.isFinite(startAt)||!Number.isFinite(endAt)||endAt<=startAt)return null;
   if(hasInRange(activityTimes,startAt,endAt))return 'web_active';
   const lastDisc=lastAtOrBefore(discontinuities,startAt);
   const lastBeatIdx=upperBound(liveBeats,startAt,b=>b.t)-1;
   const lastBeat=lastBeatIdx>=0?liveBeats[lastBeatIdx]:null;
   const beatValid=Boolean(lastBeat&&(lastDisc===null||lastBeat.t>lastDisc)&&startAt-lastBeat.t<=timeoutMs);
   if(beatValid&&lastBeat.generating===1&&!hasInRange(finishes,lastBeat.t,startAt))return 'web_active';
   const run=lastAtOrBefore(runs,startAt,r=>r.start);
   if(run?.activeUntil>startAt)return 'web_active';
   if(run?.until>startAt)return 'unknown';
   if(hasInRange(discontinuities,startAt,endAt))return 'unknown';
   // A confirmed finish supersedes an older active beat only after
   // checking every overlapping run above.
   if(!beatValid)return 'unknown';
   let prevT=lastBeat.t;
   for(let i=lastBeatIdx+1;i<liveBeats.length&&liveBeats[i].t<=endAt;i++){
    const b=liveBeats[i];
    if(b.t-prevT>timeoutMs||b.generating!==0)return 'unknown';
    prevT=b.t;
   }
   if(endAt-prevT>timeoutMs)return 'unknown';
   return 'web_idle';
  }
 };
}
export function classifyWebInterval(startAt,endAt,events,healthEvents=[],timeoutMs=HEARTBEAT_TIMEOUT_MS){
 return createWebClassifier(events,healthEvents,timeoutMs).classify(startAt,endAt);
}
const tiers=new Set(['default','standard','fast','priority','ultrafast','auto','flex']);
const tier=x=>tiers.has(x)?x:null;
function processLine(db,row,s,id,pos,cut,thread){
 const {payload:p,type}=row;
 if(!p)return;
 if(type==='session_meta'){
  s.version=safe(p.cli_version);
  s.setting=null;s.speed=null;s.hasContext=false;
  return;
 }
 if(type==='event_msg'){
  if(p.type==='thread_settings_applied'){
   const t=p.thread_settings,at=Date.parse(row.timestamp);
   // A rollout may contain inherited metadata. Only trust its own thread.
   s.setting=thread&&p.thread_id===thread&&Number.isFinite(at)&&t
    ?{model:safe(t.model),effort:safe(t.reasoning_effort),tier:tier(t.service_tier),at}
    :null;
   return;
  }
  if(['task_started','task_complete','turn_aborted'].includes(p.type)){
   if(p.type!=='task_started'||s.hasContext)s.setting=null;
   s.speed=null;s.hasContext=false;
   return;
  }
 }
 if(type==='turn_context'){
  s.model=safe(p.model);s.effort=safe(p.effort);s.speed=tier(p.service_tier);
  s.hasContext=true;
  return;
 }
 if(type!=='event_msg'||p.type!=='token_count')return;
 const at=Date.parse(row.timestamp), r=p.rate_limits;
 if(!Number.isFinite(at))return;
 if(at>=cut && r && (!r.limit_id||r.limit_id==='codex')){
  sample(db,'log:'+id,{at,plan:safe(r.plan_type),windows:[r.primary,r.secondary].filter(Boolean).map(w=>[w.window_minutes,w.used_percent,w.resets_at])});
 }
 const u=p.info?.total_token_usage;
 if(!u)return;
 const a=[u.input_tokens,u.cached_input_tokens,u.output_tokens,u.reasoning_output_tokens,u.cache_write_input_tokens].map(n=>Number.isSafeInteger(n)&&n>=0?n:null);
 if(a[0]===null||a[2]===null)return;
 const old=s.a;s.a=a;
 if(at<cut)return;
 const reset=old && (a[0]<old[0]||a[2]<old[2]);
 if(reset){db.prepare("INSERT INTO health VALUES(?,'counter_reset')").run(at);return}
 const d=a.map((x,i)=>x===null?null:old?(old[i]===null?null:x-old[i]):x);
 if(!d[0]&&!d[2])return;
 if(d[1]>d[0]||d[3]>d[2]||d.some(n=>n<0)){db.prepare("INSERT INTO health VALUES(?,'invalid_delta')").run(at);return}
 const t=s.setting;
 const applied=s.hasContext&&t&&t.at<=at&&t.model&&t.model===s.model&&t.effort===s.effort?t.tier:null;
 const speed=s.speed&&applied&&s.speed!==applied?null:s.speed??applied;
 db.prepare('INSERT OR REPLACE INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(at,id,pos,s.model??null,s.effort??null,speed,s.version??null,p.info.model_context_window??null,...d,p.info.last_token_usage && (p.info.last_token_usage.input_tokens!==d[0]||p.info.last_token_usage.output_tokens!==d[2])?'aggregate':old?'delta':'initial');
}
export function scan(db,root,cut=Date.now()-30*day,replayOffsets=null){
 let changed=0,errors=0;
 function walk(dir){
  for(const e of fs.readdirSync(dir,{withFileTypes:true})){
   if(e.isSymbolicLink())continue;
   const file=path.join(dir,e.name);
   if(e.isDirectory()){walk(file);continue}
   const zipped=e.name.endsWith('.jsonl.zst');
   if(!e.isFile()||(!zipped&&!e.name.endsWith('.jsonl')))continue;
   try{
    const st=fs.statSync(file);if(st.mtimeMs<cut)continue;
    const id=createHash('sha256').update(e.name.replace(/\.zst$/,'')).digest('hex').slice(0,24);
    const thread=e.name.match(/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\.jsonl(?:\.zst)?$/i)?.[1];
    const cur=db.prepare('SELECT * FROM cursors WHERE session=?').get(id);
    if(cur?.mtime===st.mtimeMs&&(zipped||cur.offset===st.size))continue;
    const raw=zipped?zstdDecompressSync(fs.readFileSync(file),{maxOutputLength:512*1024*1024}):null;
    // Historical replay stops at the saved cursor, even for an active rollout.
    const size=Math.min(raw?.length??st.size,replayOffsets?.get(id)??Infinity);
    const restart= !cur||cur.offset>size||(cur.offset===size&&st.mtimeMs!==cur.mtime);
    let pos=restart?0:cur.offset,s=restart?{}:JSON.parse(cur.state);
    const fd=fs.openSync(file,'r');
    try{
     transaction(db,()=>{
      let offset=pos,tail=Buffer.alloc(0);
      while(offset<size){
       const buf=Buffer.allocUnsafe(Math.min(262144,size-offset));
       const n=raw?raw.copy(buf,0,offset,offset+buf.length):fs.readSync(fd,buf,0,buf.length,offset);if(!n)break;
       offset+=n;
       const block=Buffer.concat([tail,buf.subarray(0,n)]);
       let start=0,end;
       while((end=block.indexOf(10,start))!==-1){
        const line=block.subarray(start,end);
        const atPos=pos;pos+=end-start+1;start=end+1;
        if(!line.includes('"token_count"')&&!line.includes('"turn_context"')&&!line.includes('"session_meta"')&&
           !line.includes('"thread_settings_applied"')&&!line.includes('"task_started"')&&
           !line.includes('"task_complete"')&&!line.includes('"turn_aborted"'))continue;
        let row;try{row=JSON.parse(line.toString())}catch{errors++;continue}
        processLine(db,row,s,id,atPos,cut,thread);
       }
       tail=block.subarray(start);
      }
      db.prepare('INSERT OR REPLACE INTO cursors VALUES(?,?,?,?)').run(id,pos,JSON.stringify(s),st.mtimeMs);
     });
     changed++;
    }finally{fs.closeSync(fd)}
   }catch{errors++}
  }
 }
 walk(root);
 return {changed,errors};
}
export function exportData(db,dir){
 fs.mkdirSync(dir,{recursive:true});
 function save(name,fields,rows){
  const encode=x=>x==null?'':'"'+String(x).replaceAll('"','""')+'"';
  const fd=fs.openSync(path.join(dir,name+'.csv'),'w');
  try{
   let chunk='\uFEFF'+fields.join(',')+'\r\n';
   for(const r of rows){
    chunk+=fields.map(k=>encode(r[k])).join(',')+'\r\n';
    if(chunk.length>=65536){fs.writeFileSync(fd,chunk);chunk=''}
   }
   if(chunk)fs.writeFileSync(fd,chunk);
  }finally{fs.closeSync(fd)}
 }
 exportHistory(db,save);
 for(const table of ['costs','health','web_events']){
  const q=db.prepare("select datetime(at/1000.0,'unixepoch') as utc,* from "+table+" order by at");
  save(table,q.columns().map(c=>c.name),q.iterate());
 }
 const webEvents=db.prepare('select at,client_at,kind,generating,run_id from web_events order by at').iterate();
 const healthEvents=db.prepare("select at,kind from health where kind in ('clock_gap','stop','previous_exit_unclean') order by at").all();
 const webClassifier=createWebClassifier(webEvents,healthEvents);
 const last=new Map();
 function* rows(){
  for(const s of db.prepare('select * from samples order by at,source,minutes').iterate()){
   const key=s.minutes,prev=last.get(key),quality=classify(prev,s);last.set(key,s);
   const web_status=prev&&prev.at<s.at?webClassifier.classify(prev.at,s.at):null;
   yield {...s,utc:new Date(s.at).toISOString(),reset_utc:s.reset?new Date(s.reset*1000).toISOString():null,left:100-s.used,quality,delta_pp:quality==='same_window'?s.used-prev.used:null,web_status};
  }
 }
 save('windows',['utc','source','plan','minutes','used','left','reset_utc','quality','delta_pp','web_status'],rows());
}
