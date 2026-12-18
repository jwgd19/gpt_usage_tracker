import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {zstdCompressSync} from 'node:zlib';
import {open,scan,classify,sample,exportData} from './store.mjs';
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
 for(const f of ['tracker.mjs','client.mjs','rpc.mjs','store.mjs','profiles.mjs'])fs.copyFileSync(new URL(f,import.meta.url),path.join(base,f));
 fs.writeFileSync(path.join(base,'seed.jsonl'),'deliberately invalid');
 for(const name of ['alice','bob']){
  const home=path.resolve(dir,name);
  fs.mkdirSync(path.join(home,'sessions'),{recursive:true});
  if(name==='alice')fs.writeFileSync(path.join(home,'sessions','example.jsonl'),JSON.stringify(token(usage(112,10,4,2)))+'\n');
  const folder=storage(base,base,home).folder;
  for(const cmd of ['import','export']){
   const result=spawnSync(process.execPath,['tracker.mjs',cmd],{cwd:base,env:{...process.env,CODEX_HOME:home}});
   assert.equal(result.status,0,result.stderr.toString());
  }
  const copy=open(path.join(folder,'tracker.sqlite'));
  try{
   assert.equal(copy.prepare('select count(*) n from samples').get().n,0);
   assert.equal(copy.prepare('select count(*) n from usage').get().n,name==='alice'?1:0);
   assert.equal(fs.readdirSync(path.join(folder,'exports')).length,1);
  }finally{copy.close()}
 }
});

test.after(()=>{db.close();fs.rmSync(dir,{recursive:true})});
