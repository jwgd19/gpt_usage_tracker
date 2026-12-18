import {execFileSync} from 'node:child_process';
import {statSync} from 'node:fs';
import path from 'node:path';

function executable(file) {
  return !!file && path.isAbsolute(file) && /\.exe$/i.test(file)
    && statSync(file, {throwIfNoEntry:false})?.isFile();
}

function packageCli() {
  try {
    const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const script="[Console]::OutputEncoding=[Text.Encoding]::UTF8; $pkg=Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1; if($pkg){Join-Path $pkg.InstallLocation 'app\\resources\\codex.exe'}";
    return execFileSync(ps,['-NoProfile','-NonInteractive','-Command',script],
      {encoding:'utf8',windowsHide:true,timeout:5000,stdio:['ignore','pipe','ignore']}).trim();
  } catch {return ''}
}

export function locate(env=process.env, installed=packageCli){
  if(env.TRACKER_CLI){
    if(executable(env.TRACKER_CLI))return env.TRACKER_CLI;
    throw Error('cli_missing');
  }
  const packaged=installed();
  if(executable(packaged))return packaged;
  for(const entry of (env.PATH||'').split(path.delimiter)){
    const dir=entry.replace(/^"|"$/g,'');
    if(!path.isAbsolute(dir)||path.resolve(dir)===process.cwd())continue;
    const candidate=path.join(dir,'codex.exe');
    if(executable(candidate))return candidate;
  }
  throw Error('cli_missing');
}
