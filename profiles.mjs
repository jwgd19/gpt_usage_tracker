import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {createHash} from 'node:crypto';

export function storage(base,home,custom){
  const standard=path.resolve(home,'.codex');
  if(custom&&!path.isAbsolute(custom))throw Error('CODEX_HOME must be an absolute path');
  const profile=path.resolve(custom||standard);
  const key=process.platform==='win32'?profile.toLowerCase():profile;
  const folder=path.relative(standard,profile)
    ?path.join(base,'profiles',createHash('sha256').update(key).digest('hex').slice(0,24))
    :base;
  return {folder,root:path.join(profile,'sessions')};
}

export function lockPath(folder){
  const resolved=path.resolve(folder);
  const key=process.platform==='win32'?resolved.toLowerCase():resolved;
  const hash=createHash('sha256').update(key).digest('hex').slice(0,24);
  return process.platform==='win32'?'\\\\.\\pipe\\gpttracker-'+hash:path.join(resolved,'tracker.lock.sock');
}

export function acquireLock(folder){
  const target=lockPath(folder);
  return new Promise((resolve,reject)=>{
    const server=net.createServer();
    server.unref();
    const onError=e=>{
      server.off('listening',onListening);
      if(e.code==='EADDRINUSE')return resolve(null);
      if(e.code==='EACCES'){const err=new Error('lock_access_denied');err.code='EACCES';return reject(err)}
      reject(e);
    };
    const onListening=()=>{
      server.off('error',onError);
      resolve({
        path:target,
        close(){return new Promise(done=>server.close(()=>done()))}
      });
    };
    server.once('error',onError);
    server.once('listening',onListening);
    server.listen({path:target,exclusive:true});
  });
}

function pidAlive(pid){
  try{process.kill(pid,0);return true}catch(e){return e.code!=='ESRCH'}
}

export function isControlLive(c,{nowMs=Date.now(),uptimeSec=os.uptime(),maxAgeMs=120000,checkPid=pidAlive}={}){
  if(!c||!Number.isInteger(c.pid)||c.pid<=0)return false;
  const bootAt=nowMs-uptimeSec*1000;
  if(Number.isFinite(c.beat)&&c.beat<bootAt)return false;
  if(maxAgeMs!==null&&Number.isFinite(c.beat)&&nowMs-c.beat>maxAgeMs)return false;
  return Boolean(checkPid(c.pid));
}
