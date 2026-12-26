import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {zstdCompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {open,scan,classify,sample,exportData,readTransaction,SCHEMA_VERSION,validateWebEvent,recordWebEvent,classifyWebInterval,createWebClassifier} from './store.mjs';
import vm from 'node:vm';
import {planSpeeds,fillSpeeds} from './repair-speed.mjs';
import {createBridge,ensureToken,parseWebPort} from './bridge.mjs';
import {normalizeConfig,configChanged,pruneTabs,enqueueEvents,enqueueBounded,buildHeartbeat} from './extension/logic.js';
const db=open(':memory:');
const dir=fs.mkdtempSync('test-');
const file=dir+'/a.jsonl';
const add=x=>fs.appendFileSync(file,JSON.stringify(x)+'\n');
const usage=(i,c,o,r)=>({input_tokens:i,cached_input_tokens:c,output_tokens:o,reasoning_output_tokens:r});
const token=(u,last=u)=>({timestamp:new Date().toISOString(),type:'event_msg',payload:{type:'token_count',info:{total_token_usage:u,last_token_usage:last}}});
const all=()=>db.prepare('select * from costs order by position').all();
test('partial lines, duplicate snapshots, cache and reasoning',()=>{
 add({type:'turn_context',payload:{model:'gpt-6.3-astra',effort:'medium',cwd:'PRIVATE'}});
 add(token(usage(100,90,10,7)));add(token(usage(100,90,10,7)));
 fs.appendFileSync(file,JSON.stringify(token(usage(300100,100090,20,8),usage(300000,100000,10,1))));
 scan(db,dir);scan(db,dir);
 assert.equal(all().length,1);assert.equal(all()[0].standard_usd,0.000516);
 fs.appendFileSync(file,'\n');scan(db,dir);
 assert.equal(all()[1].standard_usd,3.2806);assert.equal(all()[1].reasoning,1);
 assert(!db.prepare('select state from cursors').get().state.includes('PRIVATE'));
});
test('counter reset and replay as compressed log',()=>{
 add(token(usage(0,0,0,0)));add(token(usage(200,10,10,1)));
 scan(db,dir);assert.equal(all().length,3);
 fs.writeFileSync(file+'.zst',zstdCompressSync(fs.readFileSync(file)));fs.unlinkSync(file);
 scan(db,dir);assert.equal(all().length,3);
});
test('separate session, unknown model and aggregated records',()=>{
 addSession();
 function addSession(){
 const out=dir+'/b.jsonl';
 fs.writeFileSync(out,[{type:'turn_context',payload:{model:'unknown'}},token(usage(200,0,5,2),usage(100,0,1,0))].map(x=>JSON.stringify(x)).join('\n')+'\n');
 }
 scan(db,dir);assert.equal(all().length,4);
 const b=all().find(x=>x.model==='unknown');assert.equal(b.standard_usd,null);assert.equal(b.quality,'aggregate');
});
test('independent windows, jitter, gaps, early changes, recovery',()=>{
 const a={at:100000,used:10,plan:'plus',reset:5000};
 for(const [diff,expected] of [[{reset:5001},'same_window'],[{reset:9000},'early_change'],[{at:5010000,reset:10000},'new_window'],[{at:3000000},'gap'],[{used:9},'recovery'],[{reset:null},'unknown_reset'],[{plan:'pro'},'plan_change']])
  assert.equal(classify(a,{...a,at:120000,...diff}),expected);
});
test('zero retained, missing ignored, CSV exported',()=>{
 const s={at:100000,plan:'plus',windows:[[300,0,5000],[10080,null,9000]]};
 sample(db,'rpc',s);sample(db,'rpc',s);
 assert.equal(db.prepare('select count(*) n from samples').get().n,1);
 exportData(db,dir);
 assert.match(fs.readFileSync(dir+'/windows.csv','utf8'),/"100"/);
 assert(!fs.readFileSync(dir+'/costs.csv','utf8').includes('PRIVATE'));
});
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {locate} from './rpc.mjs';
import {storage,acquireLock,isControlLive} from './profiles.mjs';
import {taskName,buildTaskXml,enableAutoStart,disableAutoStart,queryAutoStart} from './autostart.mjs';

test('CLI resolution: override, installed package, absolute PATH, missing CLI',()=>{
 const bin=path.resolve(dir,'codex.exe');
 fs.writeFileSync(bin,'fixture only');
 assert.equal(locate({TRACKER_CLI:bin},()=>''),bin);
 assert.equal(locate({},()=>bin),bin);
 assert.equal(locate({PATH:path.resolve(dir)},()=>''),bin);
 assert.throws(()=>locate({TRACKER_CLI:'relative.exe'},()=>bin),/cli_missing/);
 assert.throws(()=>locate({PATH:'.'},()=>''),/cli_missing/);
});
test('default location stays compatible, different Codex homes stay separate',()=>{
 const home=path.resolve(dir,'user'),base=path.resolve(dir,'project');
 assert.equal(storage(base,home).folder,base);
 assert.equal(storage(base,home,path.join(home,'.codex')).folder,base);
 assert.notEqual(storage(base,home,path.join(home,'a')).folder,storage(base,home,path.join(home,'b')).folder);
 assert.throws(()=>storage(base,home,'relative'));
});
test('fresh copy ignores seed, imports only the selected profile and exports locally',()=>{
 const base=path.resolve(dir,'clean');fs.mkdirSync(base);
 for(const f of ['tracker.mjs','client.mjs','rpc.mjs','store.mjs','profiles.mjs','bridge.mjs','autostart.mjs','official.mjs'])fs.copyFileSync(new URL(f,import.meta.url),path.join(base,f));
 fs.mkdirSync(path.join(base,'extension'));
 fs.copyFileSync(new URL('./extension/history-schema.mjs',import.meta.url),path.join(base,'extension/history-schema.mjs'));
 fs.writeFileSync(path.join(base,'seed.jsonl'),'deliberately invalid');
 for(const name of ['alice','bob']){
  const home=path.resolve(dir,name);
  fs.mkdirSync(path.join(home,'sessions'),{recursive:true});
  if(name==='alice')fs.writeFileSync(path.join(home,'sessions','example.jsonl'),JSON.stringify(token(usage(112,10,4,2)))+'\n');
  const folder=storage(base,base,home).folder;
  for(const cmd of ['import','export','web-token']){
   const result=spawnSync(process.execPath,['tracker.mjs',cmd],{cwd:base,env:{...process.env,CODEX_HOME:home}});
   assert.equal(result.status,0,result.stderr.toString());
  }
  const nowMs=Date.now();
  const copy=open(path.join(folder,'tracker.sqlite'));
  try{
   assert.equal(copy.prepare('select count(*) n from samples').get().n,0);
   assert.equal(copy.prepare('select count(*) n from usage').get().n,name==='alice'?1:0);
   const exportDirs=fs.readdirSync(path.join(folder,'exports'));
   assert.equal(exportDirs.length,1);
   assert.ok(fs.existsSync(path.join(folder,'exports',exportDirs[0],'web_events.csv')));
   assert.ok(fs.existsSync(path.join(folder,'web-bridge.token')));
   // Preserve old evidence, expire routine health only
   const oldTime=nowMs-31*86400000;
   copy.prepare("INSERT INTO health VALUES(?,'read_ok'),(?,'clock_gap')").run(oldTime,oldTime);
   sample(copy,'rpc',{at:oldTime,plan:'plus',windows:[[300,11,null]]});
   copy.prepare("INSERT INTO usage(at,session,position) VALUES(?,'old',2)").run(oldTime);
   recordHistory(copy,exampleHistory());
   recordWebEvent(copy,{event_id:'evt_run_0001',kind:'gen_start',tab_key:'tab1',run_id:'run1'},oldTime+10);
   recordWebEvent(copy,{event_id:'evt_old_00001',kind:'heartbeat'},nowMs-31*86400000);
   recordWebEvent(copy,{event_id:'evt_new_00001',kind:'heartbeat'},nowMs-1000);
  }finally{copy.close()}
  const reimp=spawnSync(process.execPath,['tracker.mjs','import'],{cwd:base,env:{...process.env,CODEX_HOME:home}});
  assert.equal(reimp.status,0,reimp.stderr.toString());
  const copy2=open(path.join(folder,'tracker.sqlite'));
  try{
   assert.deepEqual(copy2.prepare('select event_id from web_events order by at').all().map(r=>r.event_id),['evt_old_00001','evt_run_0001','evt_new_00001']);
   assert.equal(copy2.prepare('select count(*) n from official_windows_latest').get().n,1);
   const oldEvents=copy2.prepare('select * from web_events order by at').all();
   assert.equal(classifyWebInterval(oldEvents[0].at,oldEvents[0].at+50,oldEvents),'web_active');
   assert.deepEqual(copy2.prepare('SELECT kind FROM health WHERE at<?').all(nowMs-30*86400000).map(r=>r.kind),['clock_gap']);
   for(const table of ['usage','samples'])assert.equal(copy2.prepare('SELECT count(*) n FROM '+table+' WHERE at<?').get(nowMs-30*86400000).n,1);
  }finally{copy2.close()}
 }
 assert.notEqual(
  fs.readFileSync(path.join(storage(base,base,path.resolve(dir,'alice')).folder,'web-bridge.token'),'utf8'),
  fs.readFileSync(path.join(storage(base,base,path.resolve(dir,'bob')).folder,'web-bridge.token'),'utf8')
 );
});

test('log rate_limits extraction retains zero and ignores non-codex buckets',()=>{
 const logDb=open(':memory:');
 const logDir=path.join(dir,'ratelog');
 fs.mkdirSync(logDir,{recursive:true});
 const ts=new Date().toISOString();
 const rows=[
  {timestamp:ts,type:'event_msg',payload:{type:'token_count',rate_limits:{limit_id:'codex',plan_type:'plus',primary:{window_minutes:300,used_percent:0,resets_at:1800000000},secondary:{window_minutes:10080,used_percent:12,resets_at:1800500000}},info:{total_token_usage:usage(50,10,5,1),last_token_usage:usage(50,10,5,1)}}},
  {timestamp:ts,type:'event_msg',payload:{type:'token_count',rate_limits:{limit_id:'other_bucket',plan_type:'plus',primary:{window_minutes:300,used_percent:99,resets_at:1800000000}},info:{total_token_usage:usage(50,10,5,1),last_token_usage:usage(0,0,0,0)}}}
 ];
 fs.writeFileSync(path.join(logDir,'sess.jsonl'),rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
 scan(logDb,logDir);
 const got=logDb.prepare('select minutes,used,plan from samples order by minutes').all().map(r=>({...r}));
 assert.deepEqual(got,[{minutes:300,used:0,plan:'plus'},{minutes:10080,used:12,plan:'plus'}]);
 logDb.close();
});

test('database upgrade from Phase 1 preserves history and refreshes costs view',()=>{
 const legacyPath=path.join(dir,'legacy.sqlite');
 const raw=new DatabaseSync(legacyPath);
 raw.exec(`
  CREATE TABLE samples(at INTEGER,source TEXT,plan TEXT,minutes INTEGER,used REAL,reset INTEGER,PRIMARY KEY(at,source,minutes));
  CREATE TABLE usage(at INTEGER,session TEXT,position INTEGER,model TEXT,effort TEXT,speed TEXT,version TEXT,context_limit INTEGER,input INTEGER,cached INTEGER,output INTEGER,reasoning INTEGER,cache_write INTEGER,quality TEXT,PRIMARY KEY(session,position));
  CREATE TABLE cursors(session TEXT PRIMARY KEY,offset INTEGER,state TEXT,mtime REAL);
  CREATE TABLE health(at INTEGER,kind TEXT);
  CREATE TABLE control(id INTEGER PRIMARY KEY,pid INTEGER,beat INTEGER,stop INTEGER,next INTEGER);
  CREATE VIEW costs AS SELECT *, 999 AS standard_usd FROM usage;
  INSERT INTO samples VALUES(1700000000000,'rpc','plus',300,15,1700010000);
  INSERT INTO usage VALUES(1700000000000,'abc',0,'gpt-6.3-astra','medium',null,'1.0',400000,100,90,10,7,null,'initial');
 `);
 assert.equal(raw.prepare('PRAGMA user_version').get().user_version,0);
 assert.equal(raw.prepare('select standard_usd from costs').get().standard_usd,999);
 raw.close();

 const upgraded=open(legacyPath);
 try{
  assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version,SCHEMA_VERSION);
  assert.equal(upgraded.prepare('select count(*) n from samples').get().n,1);
  assert.equal(upgraded.prepare('select standard_usd from costs').get().standard_usd,0.000516);
  assert.equal(upgraded.prepare('select count(*) n from web_events').get().n,0);
 }finally{upgraded.close()}
});

test('web event validation, deduplication, and multi-tab separation',()=>{
 const wdb=open(':memory:');
 try{
  assert.throws(()=>validateWebEvent({event_id:'evt_12345678',kind:'heartbeat',prompt:'secret'}),/unknown_field/);
  assert.throws(()=>validateWebEvent({event_id:'evt_12345678',kind:'gen_start',tab_key:'tab_a'}),/invalid_run_id/);
  assert.throws(()=>validateWebEvent({event_id:'evt_12345678',kind:'heartbeat',run_id:'run_a'}),/invalid_run_id/);
  assert.throws(()=>validateWebEvent({event_id:'short',kind:'heartbeat'}),/invalid_event_id/);

  const t0=1766000000000;
  assert.deepEqual(recordWebEvent(wdb,{event_id:'evt_start_001',kind:'gen_start',tab_key:'tab_a',run_id:'run_a',client_at:t0},t0),{accepted:true,duplicate:false});
  assert.deepEqual(recordWebEvent(wdb,{event_id:'evt_start_001',kind:'gen_start',tab_key:'tab_a',run_id:'run_a',client_at:t0},t0+500),{accepted:false,duplicate:true,reason:'duplicate_event_id'});
  assert.deepEqual(recordWebEvent(wdb,{event_id:'evt_start_002',kind:'gen_start',tab_key:'tab_a',run_id:'run_a',client_at:t0+100},t0+600),{accepted:false,duplicate:true,reason:'duplicate_run_start'});
  // Concurrent second tab is recorded independently
  assert.deepEqual(recordWebEvent(wdb,{event_id:'evt_start_b01',kind:'gen_start',tab_key:'tab_b',run_id:'run_b',client_at:t0+200},t0+700),{accepted:true,duplicate:false});
  // First terminal event accepted, duplicate terminal event (end or cancel) ignored
  assert.deepEqual(recordWebEvent(wdb,{event_id:'evt_end_a001',kind:'gen_end',tab_key:'tab_a',run_id:'run_a',client_at:t0+5000},t0+5000),{accepted:true,duplicate:false});
  assert.deepEqual(recordWebEvent(wdb,{event_id:'evt_can_a002',kind:'gen_cancel',tab_key:'tab_a',run_id:'run_a',client_at:t0+5100},t0+5100),{accepted:false,duplicate:true,reason:'duplicate_run_finish'});
  assert.equal(wdb.prepare('select count(*) n from web_events').get().n,3);
 }finally{wdb.close()}
});

test('heartbeat coverage marks offline and gaps unknown, exports web_status',()=>{
 const wdb=open(':memory:');
 const outDir=path.join(dir,'web-export');
 try{
  const baseAt=1766000000000;
  const reset=Math.floor((baseAt+18000000)/1000);
  // 4 samples spaced 5 minutes apart:
  // [0..5m]: continuous heartbeats, no generation -> web_idle
  // [5m..10m]: continuous heartbeats + generation -> web_active
  // [10m..15m]: heartbeat stopped at 11m (>150s gap) -> unknown
  // [15m..20m]: continuous heartbeats resumed, but clock_gap at 17m -> unknown
  for(let i=0;i<=4;i++)sample(wdb,'rpc',{at:baseAt+i*300000,plan:'plus',windows:[[300,10+i,reset]]});
  // Heartbeats for [0..11m] starting 30s before baseAt
  let seq=0;
  const beat=(ms,gen=0)=>recordWebEvent(wdb,{event_id:`hb_${String(++seq).padStart(6,'0')}`,kind:'heartbeat',active_tabs:1,generating:gen,ext_version:'0.1.0'},ms);
  for(let m=-0.5;m<=11;m+=1)beat(baseAt+m*60000,0);
  // Generation during [5m..10m]
  recordWebEvent(wdb,{event_id:'gen_s_000001',kind:'gen_start',tab_key:'tab_1',run_id:'run_1'},baseAt+6*60000);
  recordWebEvent(wdb,{event_id:'gen_e_000001',kind:'gen_end',tab_key:'tab_1',run_id:'run_1'},baseAt+6*60000+15000);
  // Heartbeats resumed for [14.5m..20m]
  for(let m=14.5;m<=20;m+=1)beat(baseAt+m*60000,0);
  // Clock gap during [15m..20m]
  wdb.prepare("INSERT INTO health VALUES(?,'clock_gap')").run(baseAt+17*60000);

  const events=wdb.prepare('select * from web_events order by at').all();
  const health=wdb.prepare("select at,kind from health where kind in ('clock_gap','stop','previous_exit_unclean') order by at").all();
  assert.equal(classifyWebInterval(baseAt,baseAt+300000,events,health),'web_idle');
  assert.equal(classifyWebInterval(baseAt+300000,baseAt+600000,events,health),'web_active');
  assert.equal(classifyWebInterval(baseAt+600000,baseAt+900000,events,health),'unknown');
  assert.equal(classifyWebInterval(baseAt+900000,baseAt+1200000,events,health),'unknown');
  // No heartbeats at all -> unknown
  assert.equal(classifyWebInterval(baseAt,baseAt+300000,[],[]),'unknown');
  // Spanning generation (started before startAt, finished inside interval) -> web_active
  const spanEvents=[
   {at:baseAt-30000,kind:'heartbeat',generating:0,run_id:null},
   {at:baseAt-10000,kind:'gen_start',generating:null,run_id:'run_span'},
   {at:baseAt+30000,kind:'heartbeat',generating:0,run_id:null},
   {at:baseAt+90000,kind:'heartbeat',generating:0,run_id:null},
   {at:baseAt+150000,kind:'gen_end',generating:null,run_id:'run_span'}
  ];
  assert.equal(classifyWebInterval(baseAt,baseAt+120000,spanEvents,[]),'web_active');

  exportData(wdb,outDir);
  const winCsv=fs.readFileSync(path.join(outDir,'windows.csv'),'utf8').trim().split('\r\n');
  assert.equal(winCsv[0],'utc,source,plan,minutes,used,left,reset_utc,quality,delta_pp,web_status');
  const statuses=winCsv.slice(1).map(line=>line.split(',').at(-1));
  assert.deepEqual(statuses,['','"web_idle"','"web_active"','"unknown"','"unknown"']);
  const webCsv=fs.readFileSync(path.join(outDir,'web_events.csv'),'utf8');
  assert.match(webCsv,/"gen_start"/);
  assert.match(webCsv,/"heartbeat"/);
 }finally{wdb.close()}
});

test('loopback HTTP bridge enforces auth, origin, size, and idempotent batch ingestion',async()=>{
 assert.equal(parseWebPort(undefined),47821);
 assert.equal(parseWebPort('off'),null);
 assert.equal(parseWebPort('49000'),49000);
 assert.throws(()=>parseWebPort('0'));
 assert.throws(()=>parseWebPort('abc'));

 const tokenPath=path.join(dir,'test-bridge.token');
 const t1=ensureToken(tokenPath);
 assert.match(t1,/^[a-f0-9]{64}$/);
 assert.equal(ensureToken(tokenPath),t1);
 const t2=ensureToken(tokenPath,{rotate:true});
 assert.notEqual(t2,t1);

 const bdb=open(':memory:');
 let mockNow=1766000000000;
 const bridge=createBridge({db:bdb,token:t2,port:0,now:()=>mockNow});
 const {host,port}=await bridge.start();
 const baseUrl=`http://${host}:${port}`;
 try{
  // Unauthenticated rejected
  assert.equal((await fetch(`${baseUrl}/v1/health`)).status,401);
  assert.equal((await fetch(`${baseUrl}/v1/health`,{headers:{Authorization:'Bearer '+'0'.repeat(64)}})).status,401);
  // Secret in URL query strictly rejected
  assert.equal((await fetch(`${baseUrl}/v1/health?token=${t2}`,{headers:{Authorization:`Bearer ${t2}`}})).status,400);
  // Disallowed web Origin rejected (CSRF protection)
  assert.equal((await fetch(`${baseUrl}/v1/events`,{method:'POST',headers:{Origin:'https://evil.example',Authorization:`Bearer ${t2}`,'Content-Type':'application/json'},body:'{}'})).status,403);
  // Valid chrome-extension Origin preflight allowed
  const pre=await fetch(`${baseUrl}/v1/events`,{method:'OPTIONS',headers:{Origin:'chrome-extension://abcdefghijklmnop'}});
  assert.equal(pre.status,204);
  assert.equal(pre.headers.get('access-control-allow-origin'),'chrome-extension://abcdefghijklmnop');
  // Authenticated health check passes
  const hRes=await fetch(`${baseUrl}/v1/health`,{headers:{Authorization:`Bearer ${t2}`}});
  assert.equal(hRes.status,200);
  assert.equal((await hRes.json()).ok,true);
  // Unsupported Content-Type rejected
  assert.equal((await fetch(`${baseUrl}/v1/events`,{method:'POST',headers:{Authorization:`Bearer ${t2}`,'Content-Type':'text/plain'},body:'{}'})).status,415);
  // Oversized payload rejected
  assert.equal((await fetch(`${baseUrl}/v1/events`,{method:'POST',headers:{Authorization:`Bearer ${t2}`,'Content-Type':'application/json'},body:'{"x":"'+'a'.repeat(9000)+'"}'})).status,413);
  // Unknown field (e.g. chat text) rejected and nothing written
  const bad=await fetch(`${baseUrl}/v1/events`,{method:'POST',headers:{Authorization:`Bearer ${t2}`,'Content-Type':'application/json'},body:JSON.stringify({event_id:'evt_bad_0001',kind:'heartbeat',text:'chat body'})});
  assert.equal(bad.status,400);
  assert.equal((await bad.json()).error,'unknown_field');
  assert.equal(bdb.prepare('select count(*) n from web_events').get().n,0);
  // Batch ingestion + idempotent retry deduplication
  const batch={events:[
   {event_id:'evt_hb_00001',kind:'heartbeat',active_tabs:2,generating:true,client_at:mockNow,ext_version:'0.1.0'},
   {event_id:'evt_gs_00001',kind:'gen_start',tab_key:'tab_1',run_id:'run_1',client_at:mockNow+100},
   {event_id:'evt_gs_00002',kind:'gen_start',tab_key:'tab_2',run_id:'run_2',client_at:mockNow+150},
   {event_id:'evt_ge_00001',kind:'gen_end',tab_key:'tab_1',run_id:'run_1',client_at:mockNow+900}
  ]};
  const ok1=await fetch(`${baseUrl}/v1/events`,{method:'POST',headers:{Origin:'chrome-extension://abcdefghijklmnop',Authorization:`Bearer ${t2}`,'Content-Type':'application/json'},body:JSON.stringify(batch)});
  assert.equal(ok1.status,200);
  assert.deepEqual(await ok1.json(),{ok:true,accepted:4,duplicates:0});
  // Replay same batch -> all duplicates, zero extra rows
  mockNow+=5000;
  const ok2=await fetch(`${baseUrl}/v1/events`,{method:'POST',headers:{Authorization:`Bearer ${t2}`,'Content-Type':'application/json'},body:JSON.stringify(batch)});
  assert.equal(ok2.status,200);
  assert.deepEqual(await ok2.json(),{ok:true,accepted:0,duplicates:4});
  assert.equal(bdb.prepare('select count(*) n from web_events').get().n,4);
 }finally{
  await bridge.close();
  bdb.close();
 }
});

test('extension logic, stop-button debounce detector, and minimal manifest guardrails',()=>{
 // Config validation
 assert.equal(normalizeConfig({port:47821,token:'a'.repeat(64)}).valid,true);
 assert.equal(normalizeConfig({port:47821,token:'short'}).valid,false);
 assert.equal(normalizeConfig({port:0,token:'a'.repeat(64)}).valid,false);

 // Tab pruning and generating aggregation
 const nowMs=1766000000000;
 const pruned=pruneTabs({
  tab_live:{lastSeen:nowMs-10000,generating:true},
  tab_idle:{lastSeen:nowMs-20000,generating:false},
  tab_stale:{lastSeen:nowMs-120000,generating:true}
 },nowMs);
 assert.equal(pruned.activeTabs,2);
 assert.equal(pruned.generating,true);
 assert.equal(pruned.tabs.tab_stale.generating,null);

 // Bounded queue deduplication
 const q=enqueueEvents([{event_id:'evt_00000001',kind:'heartbeat'}],[
  {event_id:'evt_00000001',kind:'heartbeat'},
  {event_id:'evt_00000002',kind:'heartbeat'},
  {event_id:'evt_00000003',kind:'heartbeat'}
 ],2);
 assert.deepEqual(q.map(e=>e.event_id),['evt_00000002','evt_00000003']);

 // Heartbeat matches strict server whitelist
 const hb=buildHeartbeat({activeTabs:2,generating:false,extVersion:'0.1.0',nowMs,id:'hb_test_0001'});
 assert.equal(validateWebEvent(hb).kind,'heartbeat');

 // Stop-button detector: flicker debounce, cancel detection, and tab close dispose
 const sandbox={globalThis:{}};
 sandbox.globalThis=sandbox;
 vm.runInNewContext(fs.readFileSync(new URL('./extension/detector.js',import.meta.url),'utf8'),sandbox);
 const {createDetector}=sandbox.__gpttrackerDetector;
 const emitted=[];
 let clock=nowMs,seq=0,pendingFn=null;
 const det=createDetector({
  tabKey:'tab_sim_01',
  onEvent:ev=>emitted.push(ev),
  now:()=>clock,
  makeId:()=>`id_sim_${String(++seq).padStart(4,'0')}`,
  schedule:fn=>{pendingFn=fn;return 1},
  cancelSchedule:()=>{pendingFn=null}
 });
 // Start -> brief flicker off & back on -> must NOT split run
 det.observe(true);
 det.observe(false);
 assert.ok(pendingFn);
 clock+=150;
 det.observe(true);
 assert.equal(pendingFn,null);
 assert.equal(emitted.length,1);
 // Real end after settle
 clock+=1000;
 det.observe(false);
 pendingFn();
 assert.deepEqual(emitted.map(e=>e.kind),['gen_start','gen_end']);
 assert.equal(emitted[0].run_id,emitted[1].run_id);
 // User clicks stop -> gen_cancel
 clock+=2000;
 det.observe(true);
 det.markCancelClick();
 clock+=300;
 det.observe(false);
 pendingFn();
 assert.equal(emitted.at(-1).kind,'gen_cancel');
 // Tab closes mid-generation without a confirmed cancel
 clock+=2000;
 det.observe(true);
 const beforeClose=emitted.length;
 det.dispose();
 assert.equal(emitted.length,beforeClose);
 assert.equal(det.isGenerating(),false);
 for(const ev of emitted)assert.ok(validateWebEvent(ev));

 // Manifest least-privilege guardrails
 const manifest=JSON.parse(fs.readFileSync(new URL('./extension/manifest.json',import.meta.url),'utf8'));
 assert.equal(manifest.manifest_version,3);
 assert.deepEqual(manifest.permissions,['storage','alarms']);
 assert.deepEqual(manifest.host_permissions,['http://127.0.0.1/*','https://chatgpt.com/*','https://chat.openai.com/*']);
 assert.equal(manifest.content_scripts[0].all_frames,false);
});

test('single-instance lock blocks duplicates and ignores pre-boot recycled PIDs',async()=>{
 const lockFolder=path.resolve(dir,'lock-profile');
 fs.mkdirSync(lockFolder,{recursive:true});
 const first=await acquireLock(lockFolder);
 assert.ok(first);
 const second=await acquireLock(lockFolder);
 assert.equal(second,null);
 await first.close();
 const third=await acquireLock(lockFolder);
 assert.ok(third);
 await third.close();

 const nowMs=1766000000000;
 const uptimeSec=600; // booted 10 minutes ago
 // Alive PID with recent heartbeat in current boot -> live
 assert.equal(isControlLive({pid:1234,beat:nowMs-5000},{nowMs,uptimeSec,checkPid:()=>true}),true);
 // Recycled PID whose heartbeat predates reboot -> NOT live
 assert.equal(isControlLive({pid:1234,beat:nowMs-900000},{nowMs,uptimeSec,checkPid:()=>true}),false);
 assert.equal(isControlLive({pid:1234,beat:nowMs-900000},{nowMs,uptimeSec,maxAgeMs:null,checkPid:()=>true}),false);
 // Stale heartbeat in current boot: run() allows takeover, status() still reports running/delayed
 assert.equal(isControlLive({pid:1234,beat:nowMs-180000},{nowMs,uptimeSec,maxAgeMs:120000,checkPid:()=>true}),false);
 assert.equal(isControlLive({pid:1234,beat:nowMs-180000},{nowMs,uptimeSec,maxAgeMs:null,checkPid:()=>true}),true);
 // Dead PID -> NOT live
 assert.equal(isControlLive({pid:1234,beat:nowMs-1000},{nowMs,uptimeSec,checkPid:()=>false}),false);
});

test('autostart task naming, XML generation, legacy ownership, and distinct query states',()=>{
 const home=path.resolve(dir,'u'),base=path.resolve(dir,'repo & space'),base2=path.resolve(dir,'repo-copy-2');
 const n1=taskName(base,home);
 assert.match(n1,/^GPTtracker-[a-f0-9]{12}$/);
 assert.equal(taskName(base,home,path.join(home,'.codex')),n1);
 // Two separate copies of the repo must NOT collide even with default CODEX_HOME
 assert.notEqual(taskName(base2,home),n1);
 const customName=taskName(base,home,path.join(home,'alt'));
 assert.match(customName,/^GPTtracker-[a-f0-9]{12}$/);
 assert.notEqual(customName,n1);

 const xml=buildTaskXml({
  userId:'PC\\alice',
  nodePath:'C:\\Program Files\\nodejs\\node.exe',
  scriptPath:path.join(base,'tracker.mjs'),
  workingDir:base,
  env:{CODEX_HOME:path.join(home,'alt'),TRACKER_WEB_PORT:'49001'}
 });
 assert.match(xml,/<Delay>PT25S<\/Delay>/);
 assert.match(xml,/<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/);
 assert.match(xml,/<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries>/);
 assert.match(xml,/<StopIfGoingOnBatteries>false<\/StopIfGoingOnBatteries>/);
 assert.match(xml,/<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/);
 assert.match(xml,/<LogonType>InteractiveToken<\/LogonType>/);
 assert.match(xml,/<RunLevel>LeastPrivilege<\/RunLevel>/);
 assert.match(xml,/conhost\.exe/);
 assert.match(xml,/--headless/);
 assert.match(xml,/--codex-home/);
 assert.match(xml,/--web-port 49001/);
 assert.match(xml,/repo &amp; space/);

 // Mocked schtasks enable / legacy migration / query states / disable
 const calls=[];
 let xmlSeen='';
 let legacyOwner=base; // legacy 'GPTtracker' owned by base, NOT base2
 let queryMode='ready';
 let deleteCount=0;
 const mockRun=(bin,args)=>{
  calls.push([path.basename(bin).toLowerCase(),args]);
  if(args[0]==='/Create'){
   const xmlIdx=args.indexOf('/XML');
   const buf=fs.readFileSync(args[xmlIdx+1]);
   assert.equal(buf[0],0xff);assert.equal(buf[1],0xfe); // UTF-16LE BOM
   xmlSeen=buf.subarray(2).toString('utf16le');
   return '';
  }
  if(args[0]==='/Query'&&args.includes('/XML')&&args[2]==='GPTtracker'){
   if(!legacyOwner){const e=new Error('cannot find');e.stderr=e.message;throw e}
   return `<Task><Actions><Exec><WorkingDirectory>${legacyOwner.replaceAll('&','&amp;')}</WorkingDirectory></Exec></Actions></Task>`;
  }
  if(args[0]==='/Query'){
   if(queryMode==='ready')return 'Status: Ready\n';
   if(queryMode==='disabled')return 'Status: Disabled\n';
   if(queryMode==='not_found'){const e=new Error('ERROR: The system cannot find the file specified.');e.stderr=e.message;throw e}
   if(queryMode==='access_denied'){const e=new Error('ERROR: Access is denied.');e.stderr=e.message;throw e}
   const e=new Error('ERROR: Unexpected scheduler failure');e.stderr=e.message;throw e;
  }
  if(args[0]==='/Delete'){
   if(args[2]==='GPTtracker'){legacyOwner=null;return ''}
   deleteCount++;
   if(deleteCount>1){const e=new Error('ERROR: The system cannot find the file specified.');e.stderr=e.message;throw e}
   return '';
  }
  return '';
 };
 // Another copy must NOT delete base's legacy task
 enableAutoStart({base:base2,home,env:{USERNAME:'alice',USERDOMAIN:'PC'},nodePath:'C:\\node.exe',run:mockRun});
 assert.equal(legacyOwner,base);
 // Enabling base migrates & cleans up its own legacy task
 const en=enableAutoStart({base,home,env:{USERNAME:'alice',USERDOMAIN:'PC'},nodePath:'C:\\node.exe',run:mockRun});
 assert.equal(en.name,n1);
 assert.equal(en.migratedLegacy,true);
 assert.equal(legacyOwner,null);
 assert.match(xmlSeen,/<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/);
 const createdXmlPath=calls[0][1][calls[0][1].indexOf('/XML')+1];
 assert.equal(fs.existsSync(createdXmlPath),false);
 // Distinct query states
 queryMode='ready';
 assert.equal(queryAutoStart({base,home,env:{},run:mockRun}).state,'enabled');
 queryMode='disabled';
 assert.deepEqual(queryAutoStart({base,home,env:{},run:mockRun}),{name:n1,state:'disabled',enabled:false});
 queryMode='not_found';
 assert.equal(queryAutoStart({base,home,env:{},run:mockRun}).state,'not_found');
 queryMode='access_denied';
 assert.equal(queryAutoStart({base,home,env:{},run:mockRun}).state,'access_denied');
 queryMode='error';
 assert.equal(queryAutoStart({base,home,env:{},run:mockRun}).state,'error');
 assert.equal(disableAutoStart({base,home,env:{},run:mockRun}).removed,true);
 assert.equal(disableAutoStart({base,home,env:{},run:mockRun}).removed,false);
});

test('P0-1 regression: cross-interval active run, stop boundary, and null generating state',()=>{
 const base=1766000000000;
 // Case 1: gen_start at +10, generating=1 beat at +15, no gen_end -> (20, 40] must be web_active
 const c1=[
  {at:base,client_at:base,kind:'heartbeat',generating:0,run_id:null},
  {at:base+10,client_at:base+10,kind:'gen_start',generating:null,run_id:'r1'},
  {at:base+15,client_at:base+15,kind:'heartbeat',generating:1,run_id:null}
 ];
 assert.equal(classifyWebInterval(base+20,base+40,c1,[]),'web_active');

 // Case 2: idle beat at 0, stop at +10, no beats after -> (20, 40] must be unknown
 const c2=[{at:base,client_at:base,kind:'heartbeat',generating:0,run_id:null}];
 const h2=[{at:base+10,kind:'stop'}];
 assert.equal(classifyWebInterval(base+20,base+40,c2,h2),'unknown');
 // After fresh live idle beats at +20 and +35, (25, 45] cleanly recovers to web_idle
 const c2Recovered=[
  ...c2,
  {at:base+20,client_at:base+20,kind:'heartbeat',generating:0,run_id:null},
  {at:base+35,client_at:base+35,kind:'heartbeat',generating:0,run_id:null}
 ];
 assert.equal(classifyWebInterval(base+25,base+45,c2Recovered,h2),'web_idle');

 // Case 3: heartbeats with generating=null cannot prove web_idle -> unknown
 const c3=[
  {at:base,client_at:base,kind:'heartbeat',generating:null,run_id:null},
  {at:base+30,client_at:base+30,kind:'heartbeat',generating:null,run_id:null}
 ];
 assert.equal(classifyWebInterval(base+20,base+40,c3,[]),'unknown');

 // Case 4: unclosed run without idle beat does not infinitely extrapolate as web_active or falsely mark web_idle
 const c4=[
  {at:base,client_at:base,kind:'heartbeat',generating:0,run_id:null},
  {at:base+1000,client_at:base+1000,kind:'gen_start',generating:null,run_id:'r_abandoned'}
 ];
 assert.equal(classifyWebInterval(base+20000,base+40000,c4,[]),'web_active');
 assert.equal(classifyWebInterval(base+200000,base+240000,c4,[]),'unknown');
 // Once a subsequent live idle beat confirms generating=0, later interval recovers to web_idle
 const c4Recovered=[
  ...c4,
  {at:base+60000,client_at:base+60000,kind:'heartbeat',generating:0,run_id:null},
  {at:base+120000,client_at:base+120000,kind:'heartbeat',generating:0,run_id:null}
 ];
 assert.equal(classifyWebInterval(base+90000,base+150000,c4Recovered,[]),'web_idle');
});

test('P0-2 regression: delayed replay maps activity to client_at and invalidates offline idle proof',()=>{
 const T=1766001000000;
 const events=[
  {at:T-120000,client_at:T-120000,kind:'heartbeat',generating:0,run_id:null},
  {at:T,client_at:T-90000,kind:'heartbeat',generating:0,run_id:null},
  {at:T,client_at:T-80000,kind:'gen_start',generating:null,run_id:'r_delay'},
  {at:T,client_at:T-70000,kind:'gen_end',generating:null,run_id:'r_delay'}
 ];
 // Original interval (T-100s, T-50s] must be web_active (NOT web_idle)
 assert.equal(classifyWebInterval(T-100000,T-50000,events,[]),'web_active');
 // Reconnect interval (T-50s, T+1ms] must be unknown (NOT falsely web_active and NOT falsely web_idle)
 assert.equal(classifyWebInterval(T-50000,T+1,events,[]),'unknown');
 // Wild client clock rollback/ahead marks unknown instead of web_idle
 const skewed=[
  {at:T-60000,client_at:T-60000,kind:'heartbeat',generating:0,run_id:null},
  {at:T,client_at:T+300000,kind:'heartbeat',generating:0,run_id:null}
 ];
 assert.equal(classifyWebInterval(T-30000,T+10000,skewed,[]),'unknown');
});

test('P0-4 regression: SQLite write lock returns HTTP 503 (retryable) instead of HTTP 400',async()=>{
 const busyPath=path.join(dir,'busy-bridge.sqlite');
 const bridgeDb=open(busyPath);
 bridgeDb.exec('PRAGMA busy_timeout=10;');
 const lockerDb=open(busyPath);
 const tok='b'.repeat(64);
 const bridge=createBridge({db:bridgeDb,token:tok,port:0});
 const {host,port}=await bridge.start();
 const baseUrl=`http://${host}:${port}`;
 try{
  lockerDb.exec('BEGIN IMMEDIATE');
  const busyRes=await fetch(`${baseUrl}/v1/events`,{
   method:'POST',
   headers:{Authorization:`Bearer ${tok}`,'Content-Type':'application/json'},
   body:JSON.stringify({event_id:'evt_busy_0001',kind:'heartbeat',active_tabs:0,generating:false,client_at:1766000000000})
  });
  assert.equal(busyRes.status,503);
  assert.equal((await busyRes.json()).error,'database_busy');
  lockerDb.exec('COMMIT');
  // Retry same event after unlock succeeds cleanly once
  const okRes=await fetch(`${baseUrl}/v1/events`,{
   method:'POST',
   headers:{Authorization:`Bearer ${tok}`,'Content-Type':'application/json'},
   body:JSON.stringify({event_id:'evt_busy_0001',kind:'heartbeat',active_tabs:0,generating:false,client_at:1766000000000})
  });
  assert.equal(okRes.status,200);
  assert.deepEqual(await okRes.json(),{ok:true,accepted:1,duplicates:0});
  assert.equal(bridgeDb.prepare('select count(*) n from web_events').get().n,1);
 }finally{
  await bridge.close();
  try{lockerDb.exec('ROLLBACK')}catch{}
  lockerDb.close();
  bridgeDb.close();
 }
});

test('P0-3 & P0-4 regression: extension isolates queues across config switch, retries 503, isolates bad 400 items',async()=>{
 assert.equal(configChanged({valid:true,port:47821,token:'a'.repeat(64)},{valid:true,port:47821,token:'a'.repeat(64)}),false);
 assert.equal(configChanged({valid:true,port:47821,token:'a'.repeat(64)},{valid:true,port:47822,token:'a'.repeat(64)}),true);
 assert.equal(configChanged({valid:true,port:47821,token:'a'.repeat(64)},{valid:true,port:47821,token:'b'.repeat(64)}),true);
 assert.equal(enqueueBounded([{event_id:'e1'}],[{event_id:'e2'},{event_id:'e3'}],2).dropped,1);

 // Mock Chrome MV3 APIs + fetch to test real extension/background.js end-to-end
 const localStore={};
 const sessionStore={};
 const listeners={msg:null,alarm:null};
 const makeStorage=bag=>({
  async get(keys){
   if(typeof keys==='string')return {[keys]:bag[keys]};
   const out={};for(const k of keys)out[k]=bag[k];return out;
  },
  async set(obj){Object.assign(bag,obj)}
 });
 const prevChrome=globalThis.chrome;
 const prevFetch=globalThis.fetch;
 const sentByUrl=[];
 let fetchResponder=async()=>({status:200,async json(){return {ok:true}}});

 globalThis.chrome={
  runtime:{
   getManifest:()=>({version:'0.1.0'}),
   onInstalled:{addListener(){}},
   onStartup:{addListener(){}},
   onMessage:{addListener(fn){listeners.msg=fn}}
  },
  alarms:{
   async get(){return {name:'gpttracker-heartbeat'}},
   create(){},
   onAlarm:{addListener(fn){listeners.alarm=fn}}
  },
  storage:{local:makeStorage(localStore),session:makeStorage(sessionStore)}
 };
 globalThis.fetch=async(url,opts)=>{
  sentByUrl.push({url,method:opts?.method||'GET',auth:opts?.headers?.Authorization,body:opts?.body?JSON.parse(opts.body):null});
  return fetchResponder(url,opts);
 };

 const sendMsg=msg=>new Promise(resolve=>{
  const asyncReply=listeners.msg({epoch:localStore.epoch||'initial',...msg},{},resolve);
  if(!asyncReply)setTimeout(()=>resolve(null),25);
 });

 try{
  await import('./extension/background.js?test='+Date.now());
  const tokA='a'.repeat(64),tokB='b'.repeat(64);
  // 1) Events before first configuration must NOT be queued
  await sendMsg({type:'web_event',tabKey:'tab_pre',event:{event_id:'evt_pre_0001',kind:'gen_start',tab_key:'tab_pre',run_id:'run_pre',client_at:1766000000000}});
  assert.equal((sessionStore.queue||[]).length,0);

  // 2) Configure A while A is offline -> event stays queued for A
  fetchResponder=async()=>{throw new Error('offline')};
  await sendMsg({type:'save_config',config:{port:47821,token:tokA}});
  await sendMsg({type:'web_event',tabKey:'tab_a',event:{event_id:'evt_a_000001',kind:'gen_start',tab_key:'tab_a',run_id:'run_a',client_at:1766000001000}});
  assert.ok(sessionStore.queue.some(e=>e.event_id==='evt_a_000001'));

  // 3) Switch config to B (different port & token) -> A's queued gen_start must NEVER be sent to B
  sentByUrl.length=0;
  fetchResponder=async()=>({status:200,async json(){return {ok:true}}});
  const resB=await sendMsg({type:'save_config',config:{port:47822,token:tokB}});
  assert.equal(resB.ok,true);
  const postedToB=sentByUrl.filter(x=>x.method==='POST').flatMap(x=>x.body?.events||[]);
  assert.equal(postedToB.some(e=>e.event_id==='evt_a_000001'),false);
  assert.equal(postedToB.every(e=>e.kind==='heartbeat'),true);

  await sendMsg({type:'tab_ping',epoch:'initial',tabKey:'tab_a',generating:true});
  await sendMsg({type:'web_event',epoch:'initial',tabKey:'tab_a',event:{kind:'gen_end',run_id:'run_a',event_id:'evt_tail_01'}});
  assert.equal(sessionStore.tabs.tab_a,undefined);
  assert.equal(sentByUrl.some(s=>s.body?.events.some(e=>e.run_id==='run_a')),false);
  // 4) HTTP 503 preserves queue and succeeds on retry
  sentByUrl.length=0;
  fetchResponder=async()=>({status:503,async json(){return {error:'database_busy'}}});
  await sendMsg({type:'web_event',tabKey:'tab_b',event:{event_id:'evt_b_503001',kind:'gen_start',tab_key:'tab_b',run_id:'run_b1',client_at:1766000002000}});
  assert.deepEqual(sessionStore.queue.map(e=>e.event_id),['evt_b_503001']);
  // Same config re-save keeps queue intact and delivers it once
  fetchResponder=async()=>({status:200,async json(){return {ok:true}}});
  await sendMsg({type:'save_config',config:{port:47822,token:tokB}});
  assert.equal(sessionStore.queue.length,0);
  assert.ok(sentByUrl.some(x=>x.method==='POST'&&x.body?.events?.some(e=>e.event_id==='evt_b_503001')));

  // 5) HTTP 400 on mixed batch isolates bad item and delivers valid items
  sessionStore.queue=[
   {event_id:'evt_good_001',kind:'heartbeat',active_tabs:0,generating:false,client_at:1766000003000},
   {event_id:'bad',kind:'heartbeat',bad_field:'x'},
   {event_id:'evt_good_002',kind:'heartbeat',active_tabs:0,generating:false,client_at:1766000004000}
  ];
  const acceptedSingle=[];
  fetchResponder=async(url,opts)=>{
   if(url.endsWith('/v1/health'))return {status:200};
   const evs=JSON.parse(opts.body).events;
   if(evs.some(e=>e.bad_field))return {status:400};
   acceptedSingle.push(...evs.map(e=>e.event_id));
   return {status:200};
  };
  await sendMsg({type:'ping_now'});
  assert.equal(sessionStore.queue.length,0);
  assert.ok(acceptedSingle.includes('evt_good_001'));
  assert.ok(acceptedSingle.includes('evt_good_002'));
  assert.equal(localStore.status.droppedCount,1);
 }finally{
  globalThis.chrome=prevChrome;
  globalThis.fetch=prevFetch;
 }
});

test('P1-2 & P2 regression: BFCache reset/pageshow restore and fast linear classifier with readTransaction',()=>{
 // BFCache pagehide(persisted=true) must NOT emit gen_cancel, and pageshow(persisted=true) re-attaches without duplicating
 let updateSettings;
 const winListeners={},docListeners={},sentMsgs=[];
 let obsCount=0,obsDisconnects=0,stopPresent=true;
 const sandbox={
  globalThis:{},
  __trackerSettings:{subscribe:fn=>{updateSettings=fn;fn({epoch:'initial'})}},
  crypto:{randomUUID:()=>'11111111-2222-3333-4444-555555555555'},
  chrome:{runtime:{sendMessage:m=>{sentMsgs.push(m);return Promise.resolve()}}},
  document:{
   documentElement:{},
   querySelector:()=>stopPresent?{}:null,
   addEventListener:(ev,fn)=>{(docListeners[ev]??=[]).push(fn)}
  },
  window:{addEventListener:(ev,fn)=>{(winListeners[ev]??=[]).push(fn)}},
  MutationObserver:class{observe(){obsCount++}disconnect(){obsDisconnects++}},
  setTimeout,clearTimeout,setInterval:()=>1,clearInterval:()=>{}
 };
 sandbox.globalThis=sandbox;
 vm.runInNewContext(fs.readFileSync(new URL('./extension/detector.js',import.meta.url),'utf8'),sandbox);
 vm.runInNewContext(fs.readFileSync(new URL('./extension/content.js',import.meta.url),'utf8'),sandbox);
 assert.equal(obsCount,1);
 assert.equal(sentMsgs.some(m=>m.type==='web_event'&&m.event.kind==='gen_start'),true);
 // Simulate BFCache pagehide -> must disconnect observer & NOT emit gen_cancel
 sentMsgs.length=0;
 winListeners.pagehide[0]({persisted:true});
 assert.equal(obsDisconnects,1);
 assert.equal(sentMsgs.some(m=>m.type==='web_event'&&m.event.kind==='gen_cancel'),false);
 assert.equal(sentMsgs.some(m=>m.type==='tab_bye'),true);
 // Simulate BFCache pageshow -> re-observes & pings without adding extra listeners
 sentMsgs.length=0;stopPresent=false;
 winListeners.pageshow[0]({persisted:true});
 assert.equal(obsCount,2);
 assert.equal(winListeners.pagehide.length,1);
 assert.equal(sentMsgs.some(m=>m.type==='tab_ping'),true);
 stopPresent=true;sentMsgs.length=0;
 updateSettings({epoch:'next'});
 assert.deepEqual(sentMsgs.map(m=>[m.type,m.generating,m.epoch]),[['tab_ping',null,'next']]);
 winListeners.pagehide[0]({persisted:false});
 assert.equal(sentMsgs.at(-1).type,'tab_bye');
 assert.equal(sentMsgs.some(m=>m.type==='web_event'),false);

 // P2: pre-indexed classifier handles 10,000 heartbeats x 200 intervals quickly & consistently
 const t0=1766000000000;
 const manyBeats=[];
 for(let i=0;i<10000;i++)manyBeats.push({at:t0+i*60000,client_at:t0+i*60000,kind:'heartbeat',generating:0,run_id:null});
 const started=Date.now();
 const fast=createWebClassifier(manyBeats,[]);
 for(let i=0;i<200;i++)assert.equal(fast.classify(t0+(i+1)*300000,t0+(i+2)*300000),'web_idle');
 assert.ok(Date.now()-started<1000);

 // P2: readTransaction exports cleanly without blocking
 const expPath=path.join(dir,'ro-export.sqlite');
 const expDb=open(expPath);
 const expOut=path.join(dir,'ro-out');
 try{
  sample(expDb,'rpc',{at:t0,plan:'plus',windows:[[300,10,Math.floor(t0/1000)+18000]]});
  readTransaction(expDb,()=>exportData(expDb,expOut));
  assert.ok(fs.existsSync(path.join(expOut,'windows.csv')));
 }finally{expDb.close()}
});

test('stale and partial coverage, replay, and finished runs preserve uncertainty',()=>{
 const t=1800000000000;
 const hb=(at,generating)=>({kind:'heartbeat',at,generating});
 const classify=(events,a=30,b=50)=>classifyWebInterval(a,b,events);
 const expired=pruneTabs({a:{lastSeen:t,generating:true}},t+120000);
 assert.equal(expired.lost,1);
 assert.equal(validateWebEvent(buildHeartbeat(expired)).generating,null);
 assert.equal(pruneTabs(expired.tabs,t+180000).generating,null);
 assert.equal(pruneTabs({...expired.tabs,a:{lastSeen:t+180000,generating:false}},t+180001).generating,false);
 assert.equal(classify([hb(0,0),hb(20,null)]),'unknown');
 const start={kind:'gen_start',at:1,run_id:'run1'};
 const end={kind:'gen_end',at:20,run_id:'run1'};
 assert.equal(classify([start,hb(5,1),end]),'web_idle');
 assert.equal(classify([start,hb(5,1),end,{...start,run_id:'run2'}]),'web_active');
 const replay={...start,at:t,client_at:t-2400000};
 assert.equal(classify([hb(t-500,0),replay],t-100,t+100),'unknown');
 assert.equal(classify([replay],t+5,t+500),'unknown');
 assert.equal(classify([replay,hb(t+1,0)],t+5,t+500),'web_idle');
});

import {validateHistory,historyBatches,HISTORY_LIMIT} from './extension/history-schema.mjs';
import {recordHistory} from './official.mjs';
const hTime=1766000000000;
function exampleHistory(){
 return {observed_at:hTime+10000,data_as_of:hTime,coverage_start:hTime-dayMs,
  coverage_complete:false,approximate:true,boundary_tolerance_seconds:1,
  periods:[{window_minutes:300,starts_at:hTime-18000000,ends_at:hTime,
   accounting_complete:true,used_basis_points:194.718156,breakdowns:{
    surface:{state:'present',rows:[{key:'desktop_app',basis_points:194.718156},{key:'web',basis_points:0}]},
    model:{state:'present',rows:[{key:'gpt-6.3-astra',basis_points:194.718156}]},
    turn_trigger:{state:'empty',rows:[]},thread_source:{state:'missing',rows:[]}
   }}]};
}
const dayMs=86400000;
test('official revisions, changed end, late replay, zeros and CSV on fresh and v2 databases',()=>{
 for(const legacy of [false,true]){
  const file=path.join(dir,'revision-'+legacy+'.sqlite');
  if(legacy){
   const old=new DatabaseSync(file);
   old.exec(`CREATE TABLE samples(at INTEGER,source TEXT,plan TEXT,minutes INTEGER,used REAL,reset INTEGER,PRIMARY KEY(at,source,minutes));
   CREATE TABLE web_events(event_id TEXT PRIMARY KEY,at INTEGER,client_at INTEGER,kind TEXT,tab_key TEXT,run_id TEXT,active_tabs INTEGER,generating INTEGER,ext_version TEXT);
   INSERT INTO web_events(event_id,at,kind) VALUES('prior',123,'heartbeat');
   INSERT INTO samples VALUES(1,'rpc','plus',300,1,NULL);
   PRAGMA user_version=2;`);
   old.close();
  }
  const d=open(file);
  try{
   assert.equal(d.prepare('PRAGMA user_version').get().user_version,3);
   const first=exampleHistory(),p=first.periods[0];
   assert.equal(recordHistory(d,first).accepted,1);
   p.breakdowns.surface.rows.reverse();
   assert.equal(recordHistory(d,first).duplicates,1);
   const revised=structuredClone(first);
   revised.observed_at++;
   revised.periods[0].used_basis_points=488.1152;
   assert.equal(recordHistory(d,revised).accepted,1);
   const latest=()=>d.prepare('SELECT * FROM official_windows_latest').all();
   assert.equal(latest()[0].used_basis_points,488.1152);
   const reset=structuredClone(revised);
   reset.data_as_of+=1000;
   reset.periods[0].ends_at-=5000;
   reset.periods[0].used_basis_points=0;
   reset.periods[0].breakdowns.model={state:'invalid',rows:[]};
   recordHistory(d,reset);
   first.observed_at+=50000;
   recordHistory(d,first);
   assert.equal(latest().length,1);
   assert.equal(latest()[0].used_basis_points,0);
   assert.equal(latest()[0].coverage_complete,0);
   assert.equal(latest()[0].model_state,'invalid');
   assert.equal(latest()[0].thread_source_state,'missing');
   assert.equal(latest()[0].turn_trigger_state,'empty');
   assert.deepEqual(d.prepare('select used_basis_points n from official_window_snapshots order by snapshot_id').all().map(x=>x.n),[194.718156,488.1152,0]);
   for(const table of ['samples','web_events'])assert.equal(d.prepare('select count(*) n from '+table).get().n,Number(legacy));
   const out=path.join(dir,'archive-'+legacy);
   readTransaction(d,()=>exportData(d,out));
   const csv=name=>fs.readFileSync(path.join(out,'official_'+name+'.csv'),'utf8').trim().split('\r\n');
   assert.equal(csv('windows').length,2);
   assert.equal(csv('breakdowns').length,3);
   assert.match(csv('breakdowns').join(' '),/"web","0"/);
   const shifted=structuredClone(reset);
   shifted.periods[0].starts_at+=1000;
   recordHistory(d,shifted);
   sample(d,'rpc',{at:hTime-15000,plan:'plus',windows:[[300,30,Math.floor(hTime/1000)+300]]});
   readTransaction(d,()=>exportData(d,out));
   const [header,...values]=csv('windows');
   assert.equal(values.length,2);
   for(const field of ['overlap_review','reset_review']){
    const i=header.split(',').indexOf(field);
    assert.ok(values.every(v=>v.split(',')[i]==='"1"'));
   }
   assert.equal(d.prepare('pragma foreign_key_check').all().length,0);
  }finally{d.close()}
 }
});
test('official bridge enforces boundaries, strict schema and retryable locks',async()=>{
 const file=path.join(dir,'official-bridge.sqlite');
 const d=open(file),locker=open(file),token='d'.repeat(64);
 d.exec('PRAGMA busy_timeout=10');
 const bridge=createBridge({db:d,port:0,token});
 const {port}=await bridge.start();
 const post=(body,origin='chrome-extension://'+'a'.repeat(32),secret=token)=>fetch('http://127.0.0.1:'+port+'/v1/official-history',{
  method:'POST',headers:{...(origin?{Origin:origin}:{}),Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{
  const data=exampleHistory();
  assert.equal((await post(data,null)).status,403);
  assert.equal((await post(data,'https://chatgpt.com')).status,403);
  assert.equal((await post(data,undefined,'bad')).status,401);
  assert.equal((await post({data:'a'.repeat(65537)})).status,413);
  assert.equal((await post({...data,extra:'reject'})).status,400);
  const bad=structuredClone(data.periods[0]);
  bad.breakdowns.surface.rows[0].private='reject';
  assert.equal((await post({...data,periods:[data.periods[0],bad]})).status,400);
  assert.equal(d.prepare('select count(*) n from official_window_snapshots').get().n,0);
  locker.exec('BEGIN IMMEDIATE');
  assert.equal((await post(data)).status,503);
  locker.exec('ROLLBACK');
  assert.equal((await (await post(data)).json()).accepted,1);
  assert.equal((await (await post(data)).json()).duplicates,1);
  const many={...data,periods:Array.from({length:200},()=>data.periods[0])};
  const split=historyBatches(many);
  assert.ok(split.length>1);
  assert.equal(split.flatMap(x=>x.periods).length,200);
  for(const batch of split)assert.ok(Buffer.byteLength(JSON.stringify(batch))<=HISTORY_LIMIT);
 }finally{await bridge.close();locker.close();d.close()}
});

test('passive capture on SPA navigation, direct load and off switch filters private fields',async()=>{
 const origin='https://chatgpt.com',url=origin+'/backend-api/wham/usage/plan_limit_history';
 const location={origin,href:origin+'/',pathname:'/'};
 const data=exampleHistory(),p=data.periods[0],iso=n=>new Date(n).toISOString();
 const raw={...data,account_id:'PRIVATE',data_as_of:iso(data.data_as_of),coverage_start:iso(data.coverage_start),periods:[
  {...p,id:'PRIVATE',starts_at:iso(p.starts_at),ends_at:iso(p.ends_at),breakdowns:[
   {dimension:'surface',rows:[{key:'desktop_app',basis_points:194.718156,extra:'PRIVATE'}]},
   {dimension:'model',rows:[{key:'rejected email@example.com',basis_points:5}]},
   {dimension:'turn_trigger',rows:[]}
  ]}]};
 let listener,calls=0,clones=0;
 const sent=[];
 const window={
  addEventListener(type,fn){if(type==='message')listener=fn},
  postMessage(m){sent.push(m)},
  fetch(input){
   calls++;
   const r=new Response(JSON.stringify(raw),{headers:{'content-type':'application/json'}});
   Object.defineProperty(r,'url',{value:input instanceof Request?input.url:input});
   const clone=r.clone.bind(r);
   r.clone=()=>{clones++;return clone()};
   return Promise.resolve(r);
  }
 };
 const mode=enabled=>listener({origin,source:window,data:{type:'gpttracker:mode',enabled,generation:crypto.randomUUID()}});
 vm.runInNewContext(fs.readFileSync(new URL('./extension/history-page.js',import.meta.url),'utf8'),
  {window,location,URL,Request,TextDecoder,setTimeout,clearTimeout});
 await window.fetch(url);
 location.pathname='/settings/usage';
 const first=await window.fetch(new Request(url));
 assert.equal((await first.json()).periods.length,1);
 mode(true);
 await new Promise(resolve=>setTimeout(resolve,20));
 const payload=sent.at(-1).payload;
 assert.ok(validateHistory(payload));
 assert.equal(JSON.stringify(payload).includes('PRIVATE'),false);
 assert.equal(payload.periods[0].breakdowns.model.state,'invalid');
 assert.equal(payload.periods[0].breakdowns.turn_trigger.state,'empty');
 assert.equal(payload.periods[0].breakdowns.thread_source.state,'missing');
 await window.fetch(url+'?a=1');
 await window.fetch(url+'/other');
 await window.fetch(url.replace(origin,'https://example.invalid'));
 await window.fetch(url,{method:'POST'});
 mode(false);
 await window.fetch(url);
 assert.equal(calls,7);
 assert.equal(clones,2);
});

test('official queue retries 503, ignores expired generations and purges disabled data',async()=>{
 const {syncHistory,resetHistory}=await import('./extension/history-queue.mjs');
 const prevChrome=globalThis.chrome,prevFetch=globalThis.fetch;
 const local={config:{token:'b'.repeat(64),port:47821},epoch:'new',historyEpoch:'h'};
 const session={};
 const area=bag=>({get:async()=>structuredClone(bag),set:async patch=>Object.assign(bag,structuredClone(patch))});
 globalThis.chrome={storage:{local:area(local),session:area(session)}};
 let code=503,calls=0;
 globalThis.fetch=async(url,opts)=>{
  calls++;
  assert.match(url,/127\.0\.0\.1:47821\/v1\/official-history$/);
  assert.ok(validateHistory(JSON.parse(opts.body)));
  return {status:code,json:async()=>({ok:true,accepted:1,duplicates:0})};
 };
 try{
  const msg={epoch:'new',historyEpoch:'h',payload:exampleHistory()};
  await syncHistory({...msg,epoch:'old'});
  await syncHistory({...msg,historyEpoch:'expired'});
  assert.equal(calls,0);
  await syncHistory(msg);
  assert.equal(session.historyQueue.length,1);
  code=200;
  await syncHistory();
  assert.equal(session.historyQueue.length,0);
  assert.equal(local.historyStatus.cutoff,hTime);
  assert.equal(local.historyStatus.complete,false);
  code=503;
  await syncHistory(msg);
  local.historyEnabled=false;
  await resetHistory(false);
  assert.equal(session.historyQueue.length,0);
  await syncHistory(msg);
  assert.equal(calls,3);
 }finally{globalThis.chrome=prevChrome;globalThis.fetch=prevFetch}
});

test('manifest injection through isolated relay to worker, loopback and SQLite',async()=>{
 const manifest=JSON.parse(fs.readFileSync(new URL('./extension/manifest.json',import.meta.url)));
 assert.equal(manifest.version,'0.2.0');
 const scripts=manifest.content_scripts.filter(c=>c.run_at==='document_start'&&c.matches.includes('https://chatgpt.com/*'));
 const d=open(':memory:'),secret='e'.repeat(64),bridge=createBridge({db:d,token:secret,port:0});
 const {port}=await bridge.start();
 const origChrome=globalThis.chrome,origFetch=globalThis.fetch;
 const local={config:{port,token:secret}},session={};
 const storage=data=>({get:async keys=>Object.fromEntries([keys].flat().map(k=>[k,structuredClone(data[k])])),set:async values=>Object.assign(data,structuredClone(values))});
 const noop={addListener(){}};
 let handler,notify;
 const origin='https://chatgpt.com',pathname='/settings/usage',href=origin+pathname;
 const sender={tab:{id:11},frameId:0,url:href};
 const send=(msg,source=sender)=>new Promise(resolve=>{
  if(!handler(msg,source,resolve))resolve();
 });
 const listeners=[],messages=[];
 const window={
  addEventListener(type,fn){if(type==='message')listeners.push(fn)},
  postMessage(data,target){
   assert.equal(target,origin);
   messages.push(data);
   queueMicrotask(()=>listeners.forEach(fn=>fn({source:window,origin,data:structuredClone(data)})));
  }
 };
 const messageBus={sendMessage:send,onMessage:{addListener(fn){notify=fn}}};
 const env={location:{origin,pathname,href},window,crypto,performance,URL,Request,TextDecoder,setTimeout,clearTimeout};
 const page=vm.createContext({...env}),isolated=vm.createContext({...env,chrome:{runtime:messageBus}});
 const raw={data_as_of:new Date(hTime).toISOString(),coverage_complete:false,approximate:true,
  periods:[{window_minutes:300,starts_at:new Date(hTime-18000000).toISOString(),
   ends_at:new Date(hTime).toISOString(),used_basis_points:488.1152,accounting_complete:true,
   breakdowns:[{dimension:'surface',rows:[{key:'unknown',basis_points:488.1152}]}]}]};
 window.fetch=async url=>{
  const res=new Response(JSON.stringify(raw),{headers:{'Content-Type':'application/json; charset=utf-8'}});
  Object.defineProperty(res,'url',{value:url});
  return res;
 };
 globalThis.chrome={runtime:{getManifest:()=>manifest,onMessage:{addListener(fn){handler=fn}},onInstalled:noop,onStartup:noop},
  alarms:{get:async()=>true,onAlarm:noop},tabs:{onRemoved:noop,query:async()=>[sender.tab],sendMessage:async(id,m)=>notify(m)},
  storage:{local:storage(local),session:storage(session)}};
 globalThis.fetch=(url,options)=>{
  assert.equal(url,'http://127.0.0.1:'+port+'/v1/official-history');
  options.headers.Origin='chrome-extension://'+'a'.repeat(32);
  return origFetch(url,options);
 };
 try{
  await import('./extension/background.js?integration');
  for(const script of scripts)for(const file of script.js){
   vm.runInContext(fs.readFileSync(new URL('./extension/'+file,import.meta.url),'utf8'),script.world==='MAIN'?page:isolated);
  }
  const endpoint=origin+'/backend-api/wham/usage/plan_limit_history';
  await window.fetch(endpoint);
  for(let i=0;i<100&&!local.historyStatus?.synced;i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(local.historyStatus?.cutoff,hTime);
  assert.equal(d.prepare('SELECT used_basis_points FROM official_windows_latest').get().used_basis_points,488.1152);
  assert.ok(!JSON.stringify(messages).includes(secret));
  assert.equal(await send({type:'get_state'}),undefined);
  await send({type:'set_history',enabled:false},{});
  await new Promise(r=>setImmediate(r));
  assert.equal(messages.at(-1).enabled,false);
  await window.fetch(endpoint);
  await new Promise(r=>setImmediate(r));
  assert.equal(messages.filter(m=>m.type==='gpttracker:history').length,1);
 }finally{
  globalThis.chrome=origChrome;globalThis.fetch=origFetch;
  await bridge.close();d.close();
 }
});

test('future model slugs accepted, stale same-cutoff replay does not revert latest, and discarded tabs clear tombstones',async()=>{
 // 1) Future model names like astra-7 / deep_research accepted; unsafe text rejected
 const future=exampleHistory();
 future.periods[0].breakdowns.model={state:'present',rows:[{key:'astra-7',basis_points:120},{key:'deep_research',basis_points:74.718156}]};
 future.periods[0].breakdowns.surface={state:'present',rows:[{key:'desktop-app-2',basis_points:194.718156}]};
 assert.ok(validateHistory(future,hTime+20000));
 const unsafe=structuredClone(future);
 unsafe.periods[0].breakdowns.model.rows[0].key='bad model/url';
 assert.throws(()=>validateHistory(unsafe,hTime+20000),/invalid_history/);

 // 2) Replaying stale snapshot at same data_as_of must NOT revert newer revision in official_windows_latest
 const revPath=path.join(dir,'same-cutoff-replay.sqlite');
 const rdb=open(revPath);
 try{
  const v1=exampleHistory();
  recordHistory(rdb,v1,hTime+10000);
  const v2=structuredClone(v1);
  v2.observed_at+=1000;
  v2.periods[0].used_basis_points=488.1152;
  recordHistory(rdb,v2,hTime+11000);
  // Stale cached tab replays v1 with much later observed_at
  const v1Replay=structuredClone(v1);
  v1Replay.observed_at+=60000;
  assert.equal(recordHistory(rdb,v1Replay,hTime+70000).duplicates,1);
  assert.equal(rdb.prepare('SELECT used_basis_points FROM official_windows_latest').get().used_basis_points,488.1152);
 }finally{rdb.close()}

 // 3) Chrome Memory Saver discarded tab & navigated-away tab clear tombstone, while live frozen tab stays lost
 const prevChrome=globalThis.chrome,prevFetch=globalThis.fetch;
 const local={config:{port:47821,token:'e'.repeat(64)},epoch:'ep1'};
 const oldTs=Date.now()-200000;
 const session={tabs:{
  discarded_tab:{lastSeen:oldTs,tabId:101,generating:false},
  navigated_tab:{lastSeen:oldTs,tabId:102,generating:false},
  frozen_tab:{lastSeen:oldTs,tabId:103,generating:false}
 },queue:[]};
 const tabState={
  101:{id:101,discarded:true,url:'https://chatgpt.com/'},
  102:{id:102,discarded:false,url:'https://example.com/'},
  103:{id:103,discarded:false,url:'https://chatgpt.com/'}
 };
 const bag=obj=>({async get(k){return typeof k==='string'?{[k]:obj[k]}:Object.fromEntries(k.map(x=>[x,obj[x]]))},async set(x){Object.assign(obj,x)}});
 let onMsg,onAlarm;
 const sentBeats=[];
 globalThis.chrome={
  runtime:{getManifest:()=>({version:'0.2.0'}),onMessage:{addListener(fn){onMsg=fn}},onInstalled:{addListener(){}},onStartup:{addListener(){}}},
  alarms:{async get(){return true},create(){},onAlarm:{addListener(fn){onAlarm=fn}}},
  tabs:{onRemoved:{addListener(){}},onUpdated:{addListener(){}},async get(id){if(!tabState[id])throw Error('gone');return tabState[id]}},
  storage:{local:bag(local),session:bag(session)}
 };
 globalThis.fetch=async(url,opts)=>{
  if(url.endsWith('/v1/events'))sentBeats.push(...JSON.parse(opts.body).events);
  return {status:200,async json(){return {ok:true}}};
 };
 try{
  await import('./extension/background.js?reconcile='+Date.now());
  // Trigger get_state -> discarded_tab and navigated_tab cleaned up, frozen_tab still lost
  const st1=await new Promise(resolve=>onMsg({type:'get_state'},{},resolve));
  assert.equal(st1.status.activeTabs,0);
  assert.equal(st1.status.lostTabs,1);
  assert.deepEqual(Object.keys(session.tabs),['frozen_tab']);
  // Now Chrome discards frozen_tab too -> next heartbeat recovers cleanly to generating: false (web_idle)
  tabState[103].discarded=true;
  onAlarm({name:'gpttracker-heartbeat'});
  await new Promise(r=>setTimeout(r,30));
  assert.deepEqual(Object.keys(session.tabs),[]);
  assert.equal(sentBeats.at(-1).generating,false);
  assert.equal(sentBeats.at(-1).active_tabs,0);
 }finally{
  globalThis.chrome=prevChrome;
  globalThis.fetch=prevFetch;
 }
});

import {analyzeDatabase,reconcile} from './analysis.mjs';
import {generateReport,reportCsv} from './report.mjs';

function reportFixture(name){
 const folder=path.resolve(dir,name);
 fs.mkdirSync(folder);
 const file=path.join(folder,'tracker.sqlite');
 const d=open(file);
 const addUsage=(at,input=100,cached=80,model='gpt-6.3-astra',quality='delta')=>{
  d.prepare(`INSERT INTO usage(at,session,position,model,effort,speed,input,cached,output,reasoning,quality)
   VALUES(?,'NEVER_EXPORT_SESSION',? ,?,'medium','standard',?,?,10,4,?)`).run(at,at,model,input,cached,quality);
 };
 return {folder,file,d,addUsage};
}

test('report uses a read-only snapshot, latest revisions and half-open UTC windows',()=>{
 const {folder,file,d,addUsage}=reportFixture('report-case');
 try{
  const h=exampleHistory(),p=h.periods[0],a=p.starts_at;
  recordHistory(d,h);
  h.observed_at+=100;
  p.used_basis_points=200;
  p.breakdowns.surface.rows[0].basis_points=200;
  recordHistory(d,h);
  const week=structuredClone(h);
  week.periods[0].window_minutes=10080;
  week.periods[0].starts_at=hTime-7*dayMs;
  recordHistory(d,week);
  addUsage(a-1);addUsage(a);addUsage(a+60000,300000,299000);addUsage(hTime);
  sample(d,'rpc',{at:a+1,plan:'plus',windows:[[300,10,hTime/1000],[10080,42,hTime/1000]]});
  const before=d.prepare('pragma data_version').get().data_version;
  const report=analyzeDatabase(file);
  assert.equal(report.windows.length,2);
  const five=report.windows.find(x=>x.row.window_minutes===300);
  const r=five.row;
  assert.equal(r.revisions,2);
  assert.equal(r.desktop_pp,2);
  assert.equal(r.surface_gap_bp,0);
  assert.equal(r.turn_trigger_gap_bp,null);
  assert.equal(r.events,2);
  assert.equal(r.input,300100);assert.equal(r.uncached,1020);
  assert.equal(r.output,20);assert.equal(r.reasoning,8);
  assert.equal(r.long_events,1);
  assert.ok(Math.abs(r.fixed_work-(1020*8+299080*0.4+20*40)/1e6)<1e-8);
  assert.ok(r.api_usd>r.fixed_work);
  assert.equal(r.edge_events,2);
  assert.ok(r.inner_work<r.fixed_work&&r.fixed_work<r.outer_work);
  assert.equal(r.web_coverage,0);
  assert.equal(r.reset_review,0);
  assert.equal(five.bins.reduce((n,v)=>n+v[0],0),r.input+r.output);
  assert.equal(report.windows.find(x=>x.row.window_minutes===10080).row.events,3);
  assert.equal(reportCsv(report,300).trim().split('\r\n').length,2);
  const html=fs.readFileSync(generateReport(folder),'utf8');
  assert.ok(!html.includes('NEVER_EXPORT_SESSION'));
  assert.ok(!html.includes('<!--REPORT_DATA-->'));
  assert.equal(d.prepare('pragma data_version').get().data_version,before);
 }finally{d.close()}
});

test('report preserves missing vs zero, mixed models, open cutoff, interruption and heartbeat coverage',()=>{
 const {d,file,addUsage}=reportFixture('partial');
 try{
  const h=exampleHistory(),p=h.periods[0],a=p.starts_at;
  h.data_as_of=a+120000;
  p.used_basis_points=0;p.breakdowns.surface.rows[0].basis_points=0;
  recordHistory(d,h);
  addUsage(a+10000);
  addUsage(h.data_as_of);
  recordWebEvent(d,{kind:'heartbeat',event_id:'report_beat',generating:false},a);
  recordWebEvent(d,{kind:'gen_start',event_id:'report_start',tab_key:'tab1',run_id:'run1'},a+10000);
  d.prepare("INSERT INTO health VALUES(?,'clock_gap')").run(a+60000);
  const r=analyzeDatabase(file).windows[0].row;
  assert.equal(r.events,1);assert.equal(r.closed,false);
  assert.equal(r.fixed_pp_per_unit,0);assert.equal(r.web_coverage,0.5);
  assert.equal(r.web_status,'web_active');assert.equal(r.bucket,'review');
  h.observed_at+=200;
  p.used_basis_points=null;p.breakdowns.surface={state:'missing',rows:[]};
  recordHistory(d,h);
  addUsage(a+30000,20,null,'other','aggregate');
  const m=analyzeDatabase(file).windows[0].row;
  for(const k of ['fixed_work','api_usd','desktop_pp','used_percent','cached','fixed_pp_per_unit'])assert.equal(m[k],null,k);
  assert.equal(m.unpriced,1);
  assert.equal(m.aggregate,1);
 }finally{d.close()}
});

test('report CLI respects custom profile and handles absent, old and empty data without migrating',()=>{
 const {folder,file,d}=reportFixture('blank');
 d.close();
 assert.throws(()=>analyzeDatabase(file+'-missing'));
 assert.equal(fs.existsSync(file+'-missing'),false);
 const html=generateReport(folder);
 const src=fs.readFileSync(html,'utf8');
 const js=src.split('<script>')[1].split('</script>')[0];
 new vm.Script(js);
 assert.ok(src.includes('"windows":[]'));
 const old=new DatabaseSync(file);old.exec('PRAGMA user_version=2');old.close();
 assert.throws(()=>generateReport(folder),/v3/);
 const check=new DatabaseSync(file,{readOnly:true});
 assert.equal(check.prepare('PRAGMA user_version').get().user_version,2);check.close();
 const root=folder;
 for(const name of ['report.mjs','analysis.mjs','report.html','store.mjs','profiles.mjs','official.mjs','package.json'])
  fs.copyFileSync(new URL(name,import.meta.url),path.join(root,name));
 fs.mkdirSync(path.join(root,'extension'));
 fs.copyFileSync(new URL('extension/history-schema.mjs',import.meta.url),path.join(root,'extension/history-schema.mjs'));
 const home=path.resolve(dir,'synthetic-report-home');
 const selected=storage(root,root,home).folder;
 fs.mkdirSync(selected,{recursive:true});open(path.join(selected,'tracker.sqlite')).close();
 const run=spawnSync(process.execPath,['report.mjs'],{cwd:root,encoding:'utf8',env:{...process.env,CODEX_HOME:home}});
 assert.equal(run.status,0,run.stderr);
 assert.ok(run.stdout.trim().startsWith(path.join(selected,'exports')+path.sep));
 assert.ok(fs.existsSync(run.stdout.trim()));
});

test('offline dashboard switches windows, dimensions, filters and workload assumptions',()=>{
 const {folder,d,addUsage}=reportFixture('ui');
 try{
  const h=exampleHistory();
  recordHistory(d,h);
  addUsage(hTime-30000,300000,200000);
  h.periods[0].window_minutes=10080;
  h.periods[0].starts_at=hTime-7*dayMs;
  recordHistory(d,h);
  const html=fs.readFileSync(generateReport(folder),'utf8');
  const elements=Object.fromEntries([...html.matchAll(/ id="([a-zA-Z]+)"/g)].map(m=>[m[1],{children:[],clientWidth:700}]));
  elements.data.textContent=html.split('id="data">')[1].split('</script>')[0];
  elements.dim.value='surface';elements.dim.selectedOptions=[{text:'使用端'}];
  elements.range.value='30';
  const context={window:{addEventListener(){}},document:{getElementById:id=>elements[id]}};
  vm.runInNewContext(html.split('<script>')[1].split('</script>')[0],context);
  assert.match(elements.selection.innerHTML,/1.9472%/);
  assert.match(elements.inspect.innerHTML,/RPC 采样覆盖/);
  assert.match(elements.inspect.innerHTML,/无同窗 RPC/);
  assert.match(elements.sources.innerHTML,/桌面应用/);
  assert.match(elements.scatter.innerHTML,/role="button"/);
  for(const metric of ['work','points','rate']){
   elements.metric.value=metric;elements.metric.onchange();
   assert.match(elements.trend.innerHTML,metric==='rate'?/<circle/:/<rect/);
   assert.doesNotMatch(elements.trend.innerHTML,/NaN|Infinity/);
  }
  elements.dailyQuality.value='candidate';elements.dailyQuality.onchange();
  assert.match(elements.scatter.innerHTML,/没有可对照/);
  elements.dailyQuality.value='';elements.dailyQuality.onchange();
  const history=[1,2,4,8,9].map(day=>({day,work:100,points:day,rate:100/day,used:1}));
  const [early,ok,late]=context.withBaseline(history.slice(2),history);
  assert.equal(early.baseline,null);
  assert.equal(ok.baseline,300/7);
  assert.equal(ok.windows,3);assert.equal(ok.n,3);
  assert.equal(late.baseline,300/14);
  assert.equal(late.delta,(late.rate/late.baseline-1)*100);
  assert.match(elements.work.innerHTML,/gpt-6.3-astra/);
  assert.match(elements.work.innerHTML,/加权 Token/);
  const row={starts_at:new Date(2026,11,19,23).getTime(),closed:true,accounting_complete:1,
   surface_state:'present',used_basis_points:3000,desktop_pp:15,fixed_work:80,bucket:'explore'};
  const batch=[{...row,starts_at:new Date(2026,11,19,8).getTime(),desktop_pp:5,fixed_work:16},
   row,{...row,desktop_pp:null},{...row,closed:false},{...row,fixed_work:null},
   {...row,bucket:'review',breaks:1},{...row,bucket:'review',breaks:1,overlap_review:1}];
  const [day]=context.dailyTotals(batch,'');
  assert.match(day.date,/12\/19 周六/);
  assert.equal(day.used,2);
  assert.equal(day.work,12000000);
  assert.equal(day.rate,600000);
  assert.equal(context.dailyTotals(batch,'review')[0].used,3);
  assert.equal(context.dailyTotals(batch,'candidate')[0].rate,null);
  assert.equal(context.dailyTotals([{...row,desktop_pp:0}],'')[0].rate,null);
  assert.equal(context.dailyTotals([row,{...row,starts_at:row.starts_at+5*3600000}],'').length,2);
  const fixed=elements.comparison.innerHTML;
  elements.weights.onclick({target:{dataset:{weight:'api_usd'}}});
  assert.notEqual(elements.comparison.innerHTML,fixed);
  elements.dim.value='model';elements.dim.onchange();
  assert.match(elements.legend.innerHTML,/gpt-6.3-astra/);
  elements.quality.value='candidate';elements.quality.onchange();
  assert.match(elements.rows.innerHTML,/没有窗口/);
  elements.period.onclick({target:{dataset:{m:'10080'}}});
  assert.equal(elements.compare.hidden,true);
  assert.equal(elements.daily.hidden,true);
  assert.equal(elements.models.hidden,true);
  assert.match(elements.cards.innerHTML,/周 · 已结束/);
 }finally{d.close()}
});

test('3B-1 per-model uniform weighted tokens, pure-desktop split, and no cross-surface attribution',()=>{
 const {folder,file,d,addUsage}=reportFixture('model-3b1');
 try{
  // Window 1: pure gpt-6.2-sol (must NOT apply assumed 0.25x multiplier, must NOT drop to display)
  const w1=exampleHistory();
  w1.periods[0].starts_at=hTime-3*18000000;
  w1.periods[0].ends_at=hTime-2*18000000;
  w1.periods[0].used_basis_points=200;
  w1.periods[0].breakdowns.surface={state:'present',rows:[{key:'desktop_app',basis_points:100},{key:'work_web',basis_points:100}]};
  w1.periods[0].breakdowns.model={state:'present',rows:[{key:'gpt-6.2-sol',basis_points:100},{key:'gpt-6.3-astra',basis_points:100}]};
  recordHistory(d,w1);
  addUsage(w1.periods[0].starts_at+1000,1000,0,'gpt-6.2-sol'); // 1000 + 5*10 = 1050 base weighted tokens

  // Window 2: mixed-model pure desktop (web=0, mobile=0, unknown=0) -> safe to split by official model bp
  const w2=exampleHistory();
  w2.periods[0].starts_at=hTime-2*18000000;
  w2.periods[0].ends_at=hTime-18000000;
  w2.periods[0].used_basis_points=300;
  w2.periods[0].breakdowns.surface={state:'present',rows:[{key:'desktop_app',basis_points:300}]};
  w2.periods[0].breakdowns.model={state:'present',rows:[{key:'gpt-6.3-astra',basis_points:200},{key:'gpt-6.2-sol',basis_points:100}]};
  recordHistory(d,w2);
  addUsage(w2.periods[0].starts_at+1000,2000,0,'gpt-6.3-astra'); // 2050
  addUsage(w2.periods[0].starts_at+2000,4000,0,'gpt-6.2-sol');   // 4050

  // Window 3: mixed-model WITH web activity -> must preserve model_work but NOT cross-attribute official model bp
  const w3=exampleHistory();
  w3.periods[0].starts_at=hTime-18000000;
  w3.periods[0].ends_at=hTime;
  w3.periods[0].used_basis_points=500;
  w3.periods[0].breakdowns.surface={state:'present',rows:[{key:'desktop_app',basis_points:300},{key:'work_web',basis_points:200}]};
  w3.periods[0].breakdowns.model={state:'present',rows:[{key:'gpt-6.3-astra',basis_points:400},{key:'gpt-6.2-astra',basis_points:100}]};
  recordHistory(d,w3);
  addUsage(w3.periods[0].starts_at+1000,1000,0,'gpt-6.3-astra'); // 1050
  addUsage(w3.periods[0].starts_at+2000,1000,0,'gpt-6.2-astra'); // 1050

  const report=analyzeDatabase(file);
  assert.equal(report.rules,'3B.1.3');
  const [x1,x2,x3]=report.windows;
  // W1: pure gpt-6.2-sol
  assert.equal(x1.row.model_mix,'pure');
  assert.equal(x1.row.primary_model,'gpt-6.2-sol');
  assert.equal(x1.row.weighted_tokens,1050);
  assert.equal(x1.row.fixed_work,null);
  assert.equal(x1.row.bucket,'explore');
  assert.match(x1.row.collection_gaps,/无同窗 RPC/);
  assert.match(x1.row.metadata_notes,/缓存写入未报告/);
  // W2: mixed pure desktop
  assert.equal(x2.row.model_mix,'mixed');
  assert.equal(x2.row.pure_desktop,true);
  assert.equal(x2.row.weighted_tokens,6100);
  assert.match(x2.row.metadata_notes,/多模型混合/);
  // W3: mixed with web
  assert.equal(x3.row.model_mix,'mixed');
  assert.equal(x3.row.pure_desktop,false);

  // Verify CSV includes new 3B-1 columns
  const csv=reportCsv(report,300);
  assert.match(csv,/model_mix,primary_model,primary_model_share,weighted_tokens/);
  assert.match(csv,/collection_gaps,metadata_notes/);
  assert.match(csv,/model_work_tokens/);

  // Verify dashboard modelStats() aggregation in isolated VM
  const html=fs.readFileSync(generateReport(folder),'utf8');
  const elements=Object.fromEntries([...html.matchAll(/ id="([a-zA-Z]+)"/g)].map(m=>[m[1],{children:[],clientWidth:700}]));
  elements.data.textContent=html.split('id="data">')[1].split('</script>')[0];
  elements.dim.value='surface';elements.dim.selectedOptions=[{text:'使用端'}];
  elements.range.value='30';
  const context={window:{addEventListener(){}},document:{getElementById:id=>elements[id]}};
  vm.runInNewContext(html.split('<script>')[1].split('</script>')[0],context);
  const stats=Object.fromEntries(context.modelStats(report.windows,'').map(m=>[m.model,m]));
  // gpt-6.2-sol: W1 pure (1050 / 1pp) + W2 pure-desktop split (4050 / 1pp) = 5100 / 2pp = 2550
  assert.equal(stats['gpt-6.2-sol'].pure,1);
  assert.equal(stats['gpt-6.2-sol'].split,1);
  assert.equal(stats['gpt-6.2-sol'].work,5100);
  assert.equal(stats['gpt-6.2-sol'].points,2);
  assert.equal(stats['gpt-6.2-sol'].rate,2550);
  // gpt-6.3-astra: W2 pure-desktop split ONLY (2050 / 2pp = 1025); W3 has web so NOT split
  assert.equal(stats['gpt-6.3-astra'].seen,2);
  assert.equal(stats['gpt-6.3-astra'].eligible,1);
  assert.equal(stats['gpt-6.3-astra'].rate,1025);
  // gpt-6.2-astra: appeared in W3 (mixed with web) -> seen=1, eligible=0, rate=null
  assert.equal(stats['gpt-6.2-astra'].seen,1);
  assert.equal(stats['gpt-6.2-astra'].eligible,0);
  assert.equal(stats['gpt-6.2-astra'].rate,null);
  assert.match(elements.modelRows.innerHTML,/gpt-6\.2-sol/);
 }finally{d.close()}
});

test('speed settings before or after context, replay cutoff, conflicts and thread isolation',()=>{
 const root=path.join(dir,'repair','sessions');
 fs.mkdirSync(root,{recursive:true});
 const id='11111111-1111-1111-1111-111111111111';
 const f=path.join(root,'rollout-'+id+'.jsonl');
 const log=(type,payload)=>fs.appendFileSync(f,JSON.stringify({timestamp:new Date().toISOString(),type,payload})+'\n');
 const evt=type=>log('event_msg',{type});
 const model='gpt-6.3-astra',effort='medium';
 const ctx=service_tier=>log('turn_context',{model,effort,service_tier});
 const set=(service_tier,thread_id=id)=>log('event_msg',{type:'thread_settings_applied',thread_id,
  thread_settings:{model,reasoning_effort:effort,service_tier,cwd:'NEVER_STORE'}});
 const tick=n=>log('event_msg',token(usage(n,0,0,0)).payload);
 const d=open(':memory:');
 try{
  set('default');evt('task_started');ctx();tick(1);
  assert.equal(scan(d,root).errors,0);
  assert.equal(d.prepare('SELECT speed FROM usage').get().speed,'default');
  const state=JSON.parse(d.prepare('SELECT state FROM cursors').get().state);
  assert.ok(!JSON.stringify(state).includes('NEVER_STORE')&&!JSON.stringify(state).includes(id));
  delete state.setting;delete state.hasContext;
  d.prepare('UPDATE cursors SET state=?').run(JSON.stringify(state));
  d.exec('UPDATE usage SET speed=NULL');
  tick(2);
  const plan=planSpeeds(d,root);
  assert.equal(plan.rows.length,1);
  assert.equal(plan.cursors.length,1);
  assert.equal(fillSpeeds(d,plan),1);
  assert.equal(fillSpeeds(d,plan),0);
  evt('task_complete');evt('task_started');ctx();set('fast');tick(3);
  evt('task_started');ctx();tick(4);
  set('ultrafast','other');tick(5);
  ctx('default');set('fast');tick(6);
  evt('task_complete');ctx('ultrafast');tick(7);
  assert.equal(scan(d,root).errors,0);
  assert.deepEqual(d.prepare('SELECT speed FROM usage ORDER BY position').all().map(r=>r.speed),
    ['default','default','fast',null,null,null,'ultrafast']);
  d.exec("UPDATE usage SET speed=NULL,input=999 WHERE speed='fast'");
  assert.equal(planSpeeds(d,root).rows.length,0);
 }finally{d.close()}
});

test('model cap excludes conflicts even in review mode and tolerates small rounding only',()=>{
 const {folder,file,d,addUsage}=reportFixture('cap');
 try{
  const h=exampleHistory(),p=h.periods[0];
  addUsage(hTime-20000);
  const check=(desktop,model)=>{
   h.observed_at++;
   p.used_basis_points=desktop;
   p.breakdowns.surface.rows[0].basis_points=desktop;
   p.breakdowns.model={state:'present',rows:[{key:'gpt-6.3-astra',basis_points:model},
    {key:'gpt-6.2-sol',basis_points:desktop-model}]};
   recordHistory(d,h);
   return analyzeDatabase(file).windows[0].row;
  };
  assert.equal(check(1000,999.3).model_conflict,null);
  assert.ok(check(1,0.5).model_conflict);
  const r=check(1000,200);
  assert.equal(r.bucket,'review');
  assert.match(r.model_conflict,/超出/);
  assert.equal(r.fixed_pp_per_unit,null);
  assert.equal(r.api_pp_per_usd,null);
  const html=fs.readFileSync(generateReport(folder),'utf8');
  const js=html.split('<script>')[1].split('</script>')[0];
  const eligible=vm.runInNewContext(js.slice(js.indexOf('const baseEligible='),js.indexOf('function dailyTotals'))+';baseEligible');
  assert.equal(eligible({...r,breaks:1},'review'),false);
  h.observed_at++;
  p.breakdowns.model={state:'missing',rows:[]};
  recordHistory(d,h);
  assert.match(analyzeDatabase(file).windows[0].row.model_conflict,/不可核验/);
 }finally{d.close()}
});

test('drift uses both tolerances, never folds ambiguous pairs or shortened reset windows',()=>{
 const w=(start,cut)=>({window_minutes:300,starts_at:start,ends_at:start+18000000,
  boundary_tolerance_seconds:60,data_as_of:cut,snapshot_id:cut});
 const a=w(1000,1),b=w(1056,2);
 const run=rows=>reconcile(rows,()=>false);
 const [r]=run([b,a]);
 assert.equal(r.shift_ms,56);assert.equal(r.snapshot_id,2);assert.equal(r.prior_snapshot,1);
 assert.equal(r.overlap_review,0);
 for(const other of [{...b,data_as_of:1},{...b,ends_at:b.ends_at-70000},
  {...b,boundary_tolerance_seconds:null},w(61001,2)]){
  assert.deepEqual(run([a,other]).map(x=>x.overlap_review),[1,1]);
 }
 assert.equal(reconcile([a,b],()=>true).length,2);
 assert.equal(run([a,b,w(1070,3)]).length,3);
});

test('latest shifted revision reassigns events once without deleting earlier snapshots',()=>{
 const {d,file,addUsage}=reportFixture('shift');
 try{
  const h=exampleHistory(),p=h.periods[0],start=p.starts_at;
  recordHistory(d,h);
  addUsage(start+10);addUsage(start+100);
  p.starts_at+=56;p.ends_at+=56;h.observed_at+=1000;h.data_as_of+=1000;
  recordHistory(d,h);
  const result=analyzeDatabase(file);
  assert.equal(result.windows.length,1);
  const r=result.windows[0].row;
  assert.equal(r.events,1);assert.equal(r.revisions,2);assert.equal(r.shift_ms,56);
  assert.match(reportCsv(result,300),/shift_ms,prior_start,prior_snapshot/);
  assert.equal(d.prepare('SELECT count(*) n FROM official_window_snapshots').get().n,2);
 }finally{d.close()}
});

test('batch flag and outside web gaps are contextual, activity and collection loss stay explicit',()=>{
 const {d,file,addUsage}=reportFixture('activity');
 try{
  const h=exampleHistory(),start=h.periods[0].starts_at,t=start+3600000;
  recordHistory(d,h);addUsage(t);
  d.exec('UPDATE usage SET cache_write=0');
  for(let i=0;i<10;i++)sample(d,'rpc',{at:start+i*1800000,plan:'plus',windows:[[300,1,hTime/1000]]});
  for(let i=-3;i<=3;i++)recordWebEvent(d,{kind:'heartbeat',event_id:'active_beat_'+(i+3),generating:false},t+i*60000);
  const read=()=>analyzeDatabase(file).windows[0].row;
  const r=read();
  assert.ok(r.web_coverage<0.1);assert.equal(r.active_web_coverage,1);
  assert.equal(r.bucket,'candidate',r.reasons);assert.match(r.context_notes,/整批/);
  const gap=d.prepare('INSERT INTO health VALUES(?,?)');
  gap.run(start+1000,'stop');
  assert.equal(read().bucket,'candidate');assert.equal(read().outside_breaks,1);
  assert.match(read().context_notes,/活动段外有中断/);
  gap.run(t,'clock_gap');assert.equal(read().bucket,'review');
  d.exec('DELETE FROM health');gap.run(start+1000,'invalid_delta');
  assert.equal(read().critical_breaks,1);assert.equal(read().bucket,'review');
  d.exec('DELETE FROM health');d.exec('DELETE FROM web_events');
  assert.equal(read().bucket,'explore');
 }finally{d.close()}
});

test('RPC coverage uses the active span and actual bracketing samples, preserving outside diagnostics',()=>{
 const {d,file,addUsage}=reportFixture('rpc-active');
 try{
  const h=exampleHistory(),start=h.periods[0].starts_at,min=60000,t=start+100*min;
  recordHistory(d,h);
  const read=()=>analyzeDatabase(file).windows[0].row;
  assert.equal(read().active_rpc_count,null);
  assert.equal(read().active_rpc_ok,null);
  addUsage(t);addUsage(t+10*min);d.exec('UPDATE usage SET cache_write=0');
  for(let i=-3;i<=13;i++)recordWebEvent(d,{kind:'heartbeat',event_id:'rpc_beat_'+(i+3),generating:false},t+i*min);
  const point=(offset,reset=hTime/1000,used=5)=>sample(d,'rpc',{at:t+offset,plan:'plus',windows:[[300,used,reset]]});
  const gap=d.prepare('INSERT INTO health VALUES(?,?)');
  gap.run(start+75*min,'previous_exit_unclean');gap.run(t+55*min,'stop');
  point(4*min);
  assert.match(read().active_rpc_reason,/前无同窗/);
  point(-min);
  assert.match(read().active_rpc_reason,/后无同窗/);
  point(11*min);
  const r=read();
  assert.equal(r.rpc_before_activity,t-min);assert.equal(r.rpc_after_activity,t+11*min);
  assert.equal(r.active_rpc_count,3);assert.equal(r.rpc_max_gap_min,189);
  assert.equal(r.active_rpc_max_gap_min,7);assert.equal(r.rpc_bracket_max_gap_min,7);
  assert.equal(r.active_rpc_ok,true);assert.equal(r.outside_breaks,2);
  assert.equal(r.bucket,'candidate',r.reasons);
  assert.match(reportCsv(analyzeDatabase(file),300),/active_rpc_count,active_rpc_max_gap_min,rpc_before_activity,rpc_after_activity/);
  d.exec('DELETE FROM samples; DELETE FROM health');
  point(-31*min);point(4*min);point(11*min);
  assert.equal(read().rpc_bracket_max_gap_min,35);assert.equal(read().bucket,'candidate');
  gap.run(t-20*min,'clock_gap');
  assert.equal(read().bucket,'explore');assert.match(read().active_rpc_reason,/有中断/);
  d.exec('DELETE FROM health; UPDATE samples SET at=at-1 WHERE at=(SELECT min(at) FROM samples)');
  assert.equal(read().active_rpc_ok,false);assert.match(read().active_rpc_reason,/间隔过长/);
  d.exec('DELETE FROM samples');
  point(-min,null);point(11*min);
  assert.equal(read().bucket,'explore');assert.match(read().active_rpc_reason,/重置/);
  d.exec('DELETE FROM samples');point(-min,hTime/1000-120);point(11*min);
  assert.equal(read().bucket,'review');
  d.exec('DELETE FROM samples');point(-min);point(11*min,hTime/1000,2);
  assert.match(read().active_rpc_reason,/回落/);
  d.exec('DELETE FROM samples');point(-3*min);point(13*min);
  assert.equal(read().active_rpc_count,0);assert.equal(read().active_rpc_max_gap_min,null);
  assert.equal(read().bucket,'explore');
 }finally{d.close()}
});

test('RPC never borrows from another window and cannot override token boundary protection',()=>{
 const {d,file,addUsage}=reportFixture('rpc-edge');
 try{
  const h=exampleHistory(),start=h.periods[0].starts_at;
  h.boundary_tolerance_seconds=60;
  recordHistory(d,h);
  addUsage(start+10000);d.exec('UPDATE usage SET cache_write=0');
  for(let i=-1;i<=3;i++)recordWebEvent(d,{kind:'heartbeat',event_id:'edge_beat_'+(i+1),generating:false},start+i*60000);
  const point=at=>sample(d,'rpc',{at,plan:'plus',windows:[[300,1,hTime/1000]]});
  const read=()=>analyzeDatabase(file).windows[0].row;
  point(start-1);point(start+10000);point(start+30000);point(hTime);
  assert.equal(read().rpc_before_activity,null);
  assert.equal(read().rpc_count,2);
  assert.equal(read().active_rpc_ok,false);
  point(start+1000);
  const r=read();
  assert.equal(r.active_rpc_ok,true);assert.equal(r.edge_events,1);
  assert.equal(r.bucket,'explore');assert.equal(r.reasons,'边界附近有增量');
  d.prepare('DELETE FROM samples WHERE at=?').run(start+30000);
  assert.equal(read().rpc_after_activity,null);
 }finally{d.close()}
});

test.after(()=>{db.close();fs.rmSync(dir,{recursive:true})});
