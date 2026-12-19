import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {storage} from './profiles.mjs';

const LEGACY_TASK='GPTtracker';

function normPath(p){
 const resolved=path.resolve(p);
 return process.platform==='win32'?resolved.toLowerCase():resolved;
}

export function taskName(base,home,custom){
 const {folder}=storage(base,home,custom);
 const hash=createHash('sha256').update(normPath(base)+'\0'+normPath(folder)).digest('hex').slice(0,12);
 return 'GPTtracker-'+hash;
}

export function escapeXml(value){
 return String(value)
  .replaceAll('&','&amp;')
  .replaceAll('<','&lt;')
  .replaceAll('>','&gt;')
  .replaceAll('"','&quot;')
  .replaceAll("'",'&apos;');
}

function unescapeXml(value){
 return String(value)
  .replaceAll('&apos;',"'")
  .replaceAll('&quot;','"')
  .replaceAll('&gt;','>')
  .replaceAll('&lt;','<')
  .replaceAll('&amp;','&');
}

export function quoteArg(value){
 const s=String(value);
 if(!s)return '""';
 if(!/[\s"&<>|^]/.test(s))return s;
 return '"'+s.replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"';
}

export function buildTaskArguments({nodePath,scriptPath,env={}}){
 const parts=['--headless',quoteArg(nodePath),'--no-warnings',quoteArg(scriptPath),'run'];
 if(env.CODEX_HOME)parts.push('--codex-home',quoteArg(env.CODEX_HOME));
 if(env.TRACKER_CLI)parts.push('--cli',quoteArg(env.TRACKER_CLI));
 if(env.TRACKER_WEB_PORT)parts.push('--web-port',quoteArg(env.TRACKER_WEB_PORT));
 return parts.join(' ');
}

export function buildTaskXml({
 userId,
 nodePath,
 scriptPath,
 workingDir,
 env={},
 delay='PT25S',
 conhostPath=path.join(process.env.SystemRoot||'C:\\Windows','System32','conhost.exe')
}){
 if(!userId)throw Error('Unable to determine current Windows user');
 const args=buildTaskArguments({nodePath,scriptPath,env});
 return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>GPTtracker local usage monitor (current user auto-start on logon)</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${escapeXml(userId)}</UserId>
      <Delay>${escapeXml(delay)}</Delay>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${escapeXml(userId)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${escapeXml(conhostPath)}</Command>
      <Arguments>${escapeXml(args)}</Arguments>
      <WorkingDirectory>${escapeXml(workingDir)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

function schtasksBin(){
 return path.join(process.env.SystemRoot||'C:\\Windows','System32','schtasks.exe');
}

function currentUserId(env=process.env){
 const user=env.USERNAME||os.userInfo().username;
 return env.USERDOMAIN?`${env.USERDOMAIN}\\${user}`:user;
}

function isNotFoundError(msg){
 return /cannot find|找不到|does not exist|不存在/i.test(msg);
}

function isAccessDeniedError(msg){
 return /access is denied|拒绝访问/i.test(msg);
}

function isOwnedLegacyTask(base,run){
 try{
  const out=run(schtasksBin(),['/Query','/TN',LEGACY_TASK,'/XML'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
  const m=String(out||'').match(/<WorkingDirectory>([\s\S]*?)<\/WorkingDirectory>/i);
  if(!m)return false;
  return normPath(unescapeXml(m[1].trim()))===normPath(base);
 }catch{
  return false;
 }
}

export function enableAutoStart({base,home=os.homedir(),env=process.env,nodePath=process.execPath,run=execFileSync}){
 if(process.platform!=='win32')throw Error('Auto-start is only supported on Windows');
 const name=taskName(base,home,env.CODEX_HOME);
 const xml=buildTaskXml({
  userId:currentUserId(env),
  nodePath,
  scriptPath:path.join(base,'tracker.mjs'),
  workingDir:base,
  env:{CODEX_HOME:env.CODEX_HOME,TRACKER_CLI:env.TRACKER_CLI,TRACKER_WEB_PORT:env.TRACKER_WEB_PORT}
 });
 const tmp=path.join(os.tmpdir(),`gpttracker-task-${randomBytes(6).toString('hex')}.xml`);
 fs.writeFileSync(tmp,Buffer.from('\uFEFF'+xml,'utf16le'));
 try{
  run(schtasksBin(),['/Create','/TN',name,'/XML',tmp,'/F'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
 }finally{
  fs.rmSync(tmp,{force:true});
 }
 let migratedLegacy=false;
 if(!env.CODEX_HOME&&isOwnedLegacyTask(base,run)){
  try{
   run(schtasksBin(),['/Delete','/TN',LEGACY_TASK,'/F'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
   migratedLegacy=true;
  }catch{}
 }
 return {name,delay:'25 秒',migratedLegacy};
}

export function disableAutoStart({base,home=os.homedir(),env=process.env,run=execFileSync}){
 if(process.platform!=='win32')throw Error('Auto-start is only supported on Windows');
 const name=taskName(base,home,env.CODEX_HOME);
 let removed=false;
 try{
  run(schtasksBin(),['/Delete','/TN',name,'/F'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  removed=true;
 }catch(e){
  const msg=String(e.stderr||e.stdout||e.message||'');
  if(!isNotFoundError(msg))throw e;
 }
 if(!env.CODEX_HOME&&isOwnedLegacyTask(base,run)){
  try{
   run(schtasksBin(),['/Delete','/TN',LEGACY_TASK,'/F'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
   removed=true;
  }catch(e){
   const msg=String(e.stderr||e.stdout||e.message||'');
   if(!isNotFoundError(msg))throw e;
  }
 }
 return {name,removed};
}

export function queryAutoStart({base,home=os.homedir(),env=process.env,run=execFileSync}){
 const name=taskName(base,home,env.CODEX_HOME);
 if(process.platform!=='win32')return {name,state:'not_found',enabled:false};
 try{
  const out=String(run(schtasksBin(),['/Query','/TN',name,'/FO','LIST'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']})||'');
  if(/(?:Status|状态)\s*:\s*(?:Disabled|已禁用)/i.test(out))return {name,state:'disabled',enabled:false};
  return {name,state:'enabled',enabled:true};
 }catch(e){
  const msg=String(e.stderr||e.stdout||e.message||'').trim();
  if(isNotFoundError(msg))return {name,state:'not_found',enabled:false};
  if(isAccessDeniedError(msg))return {name,state:'access_denied',enabled:false,error:msg};
  return {name,state:'error',enabled:false,error:msg};
 }
}
