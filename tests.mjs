import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {zstdCompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {open,scan,classify,sample,exportData,SCHEMA_VERSION,validateWebEvent,recordWebEvent,classifyWebInterval} from './store.mjs';
import vm from 'node:vm';
import {createBridge,ensureToken,parseWebPort} from './bridge.mjs';
import {normalizeConfig,pruneTabs,enqueueEvents,buildHeartbeat} from './extension/logic.js';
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
import {storage} from './profiles.mjs';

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
 for(const f of ['tracker.mjs','client.mjs','rpc.mjs','store.mjs','profiles.mjs','bridge.mjs'])fs.copyFileSync(new URL(f,import.meta.url),path.join(base,f));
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

test.after(()=>{db.close();fs.rmSync(dir,{recursive:true})});
