import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {open,sample,transaction,readTransaction,scan,exportData,day,HEARTBEAT_TIMEOUT_MS} from './store.mjs';
import {Client} from './client.mjs';
import {storage,acquireLock,isControlLive} from './profiles.mjs';
import {createBridge,ensureToken,parseWebPort,TOKEN_FILE} from './bridge.mjs';
import {enableAutoStart,disableAutoStart,queryAutoStart} from './autostart.mjs';
const base=path.dirname(fileURLToPath(import.meta.url));
const rawArgs=process.argv.slice(2),positional=[];
for(let i=0;i<rawArgs.length;i++){
 const a=rawArgs[i];
 if(a==='--codex-home'&&i+1<rawArgs.length){process.env.CODEX_HOME=rawArgs[++i];continue}
 if(a==='--cli'&&i+1<rawArgs.length){process.env.TRACKER_CLI=rawArgs[++i];continue}
 if(a==='--web-port'&&i+1<rawArgs.length){process.env.TRACKER_WEB_PORT=rawArgs[++i];continue}
 positional.push(a);
}
const {folder,root}=storage(base,os.homedir(),process.env.CODEX_HOME);
fs.mkdirSync(folder,{recursive:true});
process.chdir(folder);
const db=open('tracker.sqlite'), cmd=positional[0]??'status';
const now=()=>Date.now(), minute=60000;
const ctl=()=>db.prepare('select * from control where id=1').get();
const live=(c,maxAgeMs=120000)=>isControlLive(c,{nowMs:now(),maxAgeMs});
function event(kind){db.prepare('insert into health values(?,?)').run(now(),kind)}
function ingest(){
 const cut=now()-30*day;
 const r=fs.existsSync(root)?scan(db,root,cut):{changed:0,errors:0,missingSessions:true};
 if(r.errors)event('scan_errors_'+r.errors);
 transaction(db,()=>{
  db.prepare("DELETE FROM health WHERE at<? AND kind NOT IN ('clock_gap','stop','previous_exit_unclean','counter_reset','invalid_delta','scan_failed') AND kind NOT LIKE 'scan_errors_%'").run(cut);
  db.prepare('delete from cursors where mtime<?').run(cut);
 });
 return r;
}
function status(){
 console.log('数据目录',folder);
 if(db.prepare("SELECT kind FROM health WHERE kind IN ('cli_missing','read_ok') ORDER BY at DESC LIMIT 1").get()?.kind==='cli_missing')console.log('未找到 Codex，请设置 TRACKER_CLI 为官方 codex.exe 的绝对路径，再重启监测器。');
 const c=ctl(),running=live(c,null);
 console.log('服务',running?(c.stop?'停止中':now()-c.beat>90000?'心跳延迟':'运行中'):'已停止',c?'PID '+c.pid+'  心跳 '+new Date(c.beat).toLocaleString():'');
 if(running)console.log('下次账户查询',c.next?new Date(c.next).toLocaleString():'等待登录或重启');
 for(const m of [300,10080]){
  const w=db.prepare('select * from samples where minutes=? order by at desc limit 1').get(m);
  if(w)console.log(m===300?'5 小时':'周额度',100-w.used+'% 剩余','观测',new Date(w.at).toLocaleString(),'重置',w.reset?new Date(w.reset*1000).toLocaleString():'未知',w.source.split(':')[0]);
 }
 const latest=db.prepare('SELECT max(data_as_of) AS cutoff,max(received_at) AS synced FROM official_window_snapshots').get();
 if(latest.synced)console.log('官方历史最近入库',new Date(latest.synced).toLocaleString(),'最新数据截至',new Date(latest.cutoff).toLocaleString());
 const hb=db.prepare("select at,active_tabs,generating from web_events where kind='heartbeat' order by at desc limit 1").get();
 console.log('网页心跳',hb?(now()-hb.at<=HEARTBEAT_TIMEOUT_MS?'在线':'离线/未知')+'  最近 '+new Date(hb.at).toLocaleString()+(hb.active_tabs!=null?'  标签 '+hb.active_tabs:''):'暂无记录（未知）');
 console.table(db.prepare('select model,count(*) as increments,sum(input) as input,sum(cached) as cached,sum(output) as output,round(sum(standard_usd),4) as standard_usd from costs group by model').all());
 console.table(db.prepare("select datetime(at/1000,'unixepoch','localtime') as local_time,kind from health order by at desc limit 6").all());
}
async function run(){
 const webPort=parseWebPort();
 let lock;
 try{
  lock=await acquireLock(folder);
 }catch(e){
  if(e?.code==='EACCES')throw Error('单实例锁权限不足，无法启动采集器。');
  throw e;
 }
 if(!lock){console.log('Already running');return}
 const owned=transaction(db,()=>{
  const old=ctl();if(live(old))return false;
  if(old)event('previous_exit_unclean');
  db.prepare('insert or replace into control values(1,?,?,0,?)').run(process.pid,now(),now());
  return true;
 });
 if(!owned){await lock.close();console.log('Already running');return}
 const client=new Client();
 let bridge=null;
 let stop=false,last=now(),next=0,nextScan=0,failures=0,lastPoll=0;
 const quit=()=>{stop=true;client.close()};
 process.on('SIGINT',quit);process.on('SIGTERM',quit);
 event('start');
 try{
  if(webPort!==null){
   bridge=createBridge({db,token:ensureToken(TOKEN_FILE),port:webPort});
   try{
    await bridge.start();
    event('web_bridge_started');
   }catch(e){
    bridge=null;
    event(e.code==='EADDRINUSE'?'web_bridge_port_in_use':'web_bridge_failed');
   }
  }
  while(!stop){
   const c=ctl();if(c?.pid!==process.pid||c.stop)break;
   const t=now();
   if(t-last>90000||t<last){event('clock_gap');client.close();if(!failures)next=t;nextScan=t}
   last=t;
   if(t>=nextScan){
    try{ingest()}catch{event('scan_failed')}
    nextScan=t+minute;
    if(!failures && lastPoll && db.prepare('select max(at) as t from usage').get().t>t-15*minute)
     next=Math.min(next,lastPoll+5*minute);
   }
   if(t>=next){
    try{
     const result=await client.read();
     if(stop)break;
     transaction(db,()=>{sample(db,'rpc',result);event('read_ok')});
     failures=0;lastPoll=now();
     const recent=db.prepare('select max(at) as t from usage').get().t>lastPoll-15*minute;
     next=lastPoll+(recent?5:30)*minute;
     for(const [, ,reset] of result.windows){
      if(reset*1000>lastPoll)next=Math.min(next,Math.max(lastPoll+minute,reset*1000+5000));
     }
    }catch(e){
     client.close();if(stop)break;
     const kind=['cli_missing','login','rate_limit','empty','no_bucket','disconnected','rpc_error'].includes(e.message)?e.message:'read_failed';
     event(kind);failures++;
     next=['cli_missing','login'].includes(kind)?Infinity:now()+Math.max((e.wait||0)*1000,kind==='rate_limit'?30*minute:0,Math.min(60,2**Math.min(failures,6))*minute);
    }
   }
   db.prepare('update control set beat=?,next=? where pid=?').run(now(),Number.isFinite(next)?next:null,process.pid);
   await new Promise(resolve=>setTimeout(resolve,2500));
  }
 }finally{
  if(bridge)await bridge.close();
  client.close();event('stop');db.prepare('delete from control where pid=?').run(process.pid);
  await lock.close();
 }
}
try{
 switch(cmd){
  case 'run':await run();break;
  case 'status':status();break;
  case 'stop':db.exec('update control set stop=1');console.log('已请求停止，通常约 3 秒，查询中最多约 55 秒。');break;
  case 'import':console.log(ingest());status();break;
  case 'export':{
   const dir='exports/'+new Date().toISOString().replace(/[:.]/g,'-');
   readTransaction(db,()=>exportData(db,dir));console.log(path.resolve(dir));break;
  }
  case 'web-token':{
   const rotate=positional[1]==='rotate';
   const port=parseWebPort();
   const token=ensureToken(TOKEN_FILE,{rotate});
   console.log('数据目录',folder);
   console.log('本机地址',port===null?'已禁用（TRACKER_WEB_PORT=off）':'http://127.0.0.1:'+port);
   console.log('认证密钥',token);
   console.log(rotate?'已重新生成密钥，请重启监测器并同步更新浏览器插件。':'仅限本机浏览器插件填写，请勿分享此密钥。');
   break;
  }
  case 'autostart':{
   const action=positional[1]??'status';
   if(action==='enable'){
    const info=enableAutoStart({base});
    console.log('开机自启已开启（任务名：'+info.name+'，登录后延迟 '+info.delay+' 静默启动，不弹黑框，无需管理员权限）。');
    console.log('下次重启电脑自动生效；如果现在尚未运行，可双击 Start.cmd 立即启动。');
   }else if(action==='disable'){
    const info=disableAutoStart({base});
    console.log(info.removed?'已关闭开机自启（已删除任务：'+info.name+'）。':'当前未开启开机自启（未找到任务：'+info.name+'）。');
   }else if(action==='status'){
    const info=queryAutoStart({base});
    const label={
     enabled:'已开启（任务名：'+info.name+'）',
     disabled:'已注册但处于禁用状态（任务名：'+info.name+'）',
     not_found:'未开启',
     access_denied:'查询权限不足（无法确认任务状态）',
     error:'查询失败：'+(info.error||'未知错误')
    }[info.state]||'未知';
    console.log('开机自启',label);
   }else{
    throw Error('Use autostart enable | disable | status');
   }
   break;
  }
  default:throw Error('Use run | stop | status | import | export | web-token | autostart');
 }
}finally{db.close()}
