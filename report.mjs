import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {storage} from './profiles.mjs';
import {analyzeDatabase} from './analysis.mjs';

const fields=(`rules snapshot_id window_minutes starts_at ends_at analyzed_until data_as_of observed_at received_at
 coverage_start coverage_complete approximate boundary_tolerance_seconds accounting_complete closed revisions shift_ms prior_start prior_snapshot
 used_basis_points used_percent desktop_pp unknown_pp pure_desktop surface_state model_state turn_trigger_state thread_source_state
 surface_gap_bp model_gap_bp turn_trigger_gap_bp thread_source_gap_bp overlap_review reset_review model_conflict
 events models model_mix primary_model primary_model_share weighted_tokens efforts speeds input cached uncached output reasoning cache_share long_events long_share initial aggregate
 cache_write_missing unpriced price_version api_usd fixed_work fixed_pp_per_unit api_pp_per_usd edge_events inner_work outer_work
 rpc_count rpc_max_gap_min active_rpc_count active_rpc_max_gap_min rpc_before_activity rpc_after_activity rpc_bracket_max_gap_min active_rpc_ok active_rpc_reason
 web_status web_coverage active_start active_end active_web_coverage active_web_status breaks critical_breaks outside_breaks bucket primary_reason reasons collection_gaps metadata_notes context_notes
 surface_bp model_bp turn_trigger_bp thread_source_bp model_work_tokens`).split(/\s+/);

function encode(value){
 if(value==null)return '';
 if(typeof value==='number')return String(value);
 const text=String(value).replace(/^[=+@-]/,"'$&");
 return '"'+text.replaceAll('"','""')+'"';
}
export function reportCsv(data,minutes){
 const lines=[fields.join(',')];
 for(const {row,breakdown,model_work=[]} of data.windows){
  if(row.window_minutes!==minutes)continue;
  const entry={...row,rules:data.rules};
  for(const [dim,items] of Object.entries(breakdown))entry[dim+'_bp']=JSON.stringify(Object.fromEntries(items));
  entry.model_work_tokens=JSON.stringify(Object.fromEntries(model_work.map(([m,w])=>[m,w])));
  lines.push(fields.map(k=>encode(entry[k])).join(','));
 }
 return '\uFEFF'+lines.join('\r\n')+'\r\n';
}

export function generateReport(folder){
 const data=analyzeDatabase(path.join(folder,'tracker.sqlite'));
 const template=fs.readFileSync(new URL('./report.html',import.meta.url),'utf8');
 const html=template.replace('<!--REPORT_DATA-->',()=>JSON.stringify(data).replaceAll('<','\\u003c'));
 const root=path.join(folder,'exports');
 fs.mkdirSync(root,{recursive:true});
 const stamp=new Date(data.generated).toISOString().slice(0,19).replace(/:/g,'-');
 const dir=path.join(root,'report-'+stamp+'Z-'+randomBytes(3).toString('hex'));
 fs.mkdirSync(dir);
 const out=path.join(dir,'report.html');
 fs.writeFileSync(path.join(dir,'reconciliation_5h.csv'),reportCsv(data,300));
 fs.writeFileSync(path.join(dir,'reconciliation_weekly.csv'),reportCsv(data,10080));
 fs.writeFileSync(out,html);
 return out;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const base=path.dirname(fileURLToPath(import.meta.url));
  const {folder}=storage(base,os.homedir(),process.env.CODEX_HOME);
  const file=generateReport(folder);
  console.log(file);
  if(process.argv.includes('--open')&&process.platform==='win32'){
   const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','rundll32.exe');
   const child=spawn(exe,['url.dll,FileProtocolHandler',pathToFileURL(file).href],{windowsHide:true,stdio:'ignore'});
   child.on('error',()=>console.error('请使用浏览器打开上方文件。'));
  }
 }catch(err){
  console.error('报告生成失败',err.message);
  process.exitCode=1;
 }
}
