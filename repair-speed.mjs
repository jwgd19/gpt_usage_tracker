import {DatabaseSync,backup} from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {open,scan,transaction,SCHEMA_VERSION} from './store.mjs';
import {storage,acquireLock} from './profiles.mjs';

// Replay in isolation. No calls to the live importer, RPC client or bridge.
export function planSpeeds(db,root){
 const replay=open(':memory:');
 try{
  const offsets=new Map(db.prepare('SELECT session,offset FROM cursors').all().map(r=>[r.session,r.offset]));
  for(const dir of [root,path.join(path.dirname(root),'archived_sessions')]){
   if(fs.existsSync(dir)&&scan(replay,dir,0,offsets).errors)throw Error('日志解析异常，未回填');
  }
  const lookup=replay.prepare('SELECT * FROM usage WHERE session=? AND position=?');
  const rows=[],cursors=[];
  let skipped=0;
  for(const r of db.prepare('SELECT * FROM usage WHERE speed IS NULL').iterate()){
   const x=lookup.get(r.session,r.position);
   if(x?.speed&&Object.keys(r).every(k=>k==='speed'||r[k]===x[k]))rows.push(x);
   else skipped++;
  }
  // Carry the current turn across a restart only at an identical byte boundary.
  const state=replay.prepare('SELECT state FROM cursors WHERE session=? AND offset=?');
  for(const r of db.prepare('SELECT session,offset,state FROM cursors').iterate()){
   const x=state.get(r.session,r.offset);
   if(!x)continue;
   const old=JSON.parse(r.state),next=JSON.parse(x.state);
   if(old.setting!==undefined||old.model!==next.model||old.effort!==next.effort||
      JSON.stringify(old.a)!==JSON.stringify(next.a)||!next.setting?.tier)continue;
   cursors.push({...r,next:JSON.stringify({...old,setting:next.setting,hasContext:next.hasContext})});
  }
  return {rows,cursors,skipped};
 }finally{replay.close()}
}

export function fillSpeeds(db,plan){
 return transaction(db,()=>{
  const update=db.prepare('UPDATE usage SET speed=? WHERE speed IS NULL AND session=? AND position=? AND at=? AND model IS ? AND effort IS ? AND input=? AND cached IS ? AND output=? AND reasoning IS ? AND cache_write IS ? AND quality IS ? AND version IS ? AND context_limit IS ?');
  let filled=0;
  for(const r of plan.rows)filled+=update.run(r.speed,r.session,r.position,r.at,r.model,r.effort,r.input,r.cached,r.output,r.reasoning,r.cache_write,r.quality,r.version,r.context_limit).changes;
  const cursor=db.prepare('UPDATE cursors SET state=? WHERE session=? AND offset=? AND state=?');
  for(const r of plan.cursors)cursor.run(r.next,r.session,r.offset,r.state);
  return filled;
 });
}

async function main(){
 const apply=process.argv[2]==='--apply';
 const {folder,root}=storage(path.dirname(fileURLToPath(import.meta.url)),os.homedir(),process.env.CODEX_HOME);
 const file=path.join(folder,'tracker.sqlite');
 if(!fs.existsSync(file))throw Error('未找到数据库');
 const lock=apply?await acquireLock(folder):null;
 if(apply&&!lock)throw Error('请先停止采集器');
 let db;
 try{
  db=new DatabaseSync(file,{readOnly:!apply});
  if(db.prepare('PRAGMA user_version').get().user_version!==SCHEMA_VERSION)throw Error('数据库版本不匹配');
  const plan=planSpeeds(db,root);
  console.log({matched:plan.rows.length,skipped:plan.skipped,cursors:plan.cursors.length});
  if(!apply||!(plan.rows.length+plan.cursors.length))return;
  fs.mkdirSync(path.join(folder,'exports'),{recursive:true});
  const dest=path.join(fs.mkdtempSync(path.join(folder,'exports','speed-backup-')),'tracker.sqlite');
  await backup(db,dest);
  const copy=new DatabaseSync(dest,{readOnly:true});
  try{
   if(copy.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('备份校验失败');
  }finally{copy.close()}
  console.log('Backup',dest);
  console.log({filled:fillSpeeds(db,plan)});
 }finally{db?.close();await lock?.close()}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 main().catch(e=>{console.error('速度修复未完成',e.code??e.message);process.exitCode=1});
}
