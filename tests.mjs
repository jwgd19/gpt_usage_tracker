import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {zstdCompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {open,scan,classify,sample,exportData,readTransaction,SCHEMA_VERSION,validateWebEvent,recordWebEvent,classifyWebInterval,createWebClassifier} from './store.mjs';
import vm from 'node:vm';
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
 for(const f of ['tracker.mjs','client.mjs','rpc.mjs','store.mjs','profiles.mjs','bridge.mjs','autostart.mjs'])fs.copyFileSync(new URL(f,import.meta.url),path.join(base,f));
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
  const copy=open(path.join(folder,'tracker.sqlite'));
  try{
   assert.equal(copy.prepare('select count(*) n from samples').get().n,0);
   assert.equal(copy.prepare('select count(*) n from usage').get().n,name==='alice'?1:0);
   const exportDirs=fs.readdirSync(path.join(folder,'exports'));
   assert.equal(exportDirs.length,1);
   assert.ok(fs.existsSync(path.join(folder,'exports',exportDirs[0],'web_events.csv')));
   assert.ok(fs.existsSync(path.join(folder,'web-bridge.token')));
   // Verify 30-day retention removes expired web_events while keeping recent ones
   const nowMs=Date.now();
   recordWebEvent(copy,{event_id:'evt_old_00001',kind:'heartbeat'},nowMs-31*86400000);
   recordWebEvent(copy,{event_id:'evt_new_00001',kind:'heartbeat'},nowMs-1000);
  }finally{copy.close()}
  const reimp=spawnSync(process.execPath,['tracker.mjs','import'],{cwd:base,env:{...process.env,CODEX_HOME:home}});
  assert.equal(reimp.status,0,reimp.stderr.toString());
  const copy2=open(path.join(folder,'tracker.sqlite'));
  try{
   assert.deepEqual(copy2.prepare('select event_id from web_events order by at').all().map(r=>r.event_id),['evt_new_00001']);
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
 assert.equal(Object.hasOwn(pruned.tabs,'tab_stale'),false);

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
 // Tab closes mid-generation -> gen_cancel via dispose
 clock+=2000;
 det.observe(true);
 det.dispose();
 assert.equal(emitted.at(-1).kind,'gen_cancel');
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
  const asyncReply=listeners.msg(msg,{},resolve);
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
 const winListeners={},docListeners={},sentMsgs=[];
 let obsCount=0,obsDisconnects=0,stopPresent=true;
 const sandbox={
  globalThis:{},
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

test.after(()=>{db.close();fs.rmSync(dir,{recursive:true})});
