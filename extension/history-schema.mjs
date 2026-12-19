// Pure schema shared by the MV3 worker and the loopback receiver.
export const HISTORY_LIMIT=64*1024;
export const dimensions=['surface','model','turn_trigger','thread_source'];
const windowFields=['window_minutes','starts_at','ends_at','accounting_complete','used_basis_points','breakdowns'];
const envelope=['observed_at','data_as_of','coverage_start','coverage_complete','approximate','boundary_tolerance_seconds','periods'];
function check(ok){
 if(!ok)throw Object.assign(Error('invalid_history'),{isValidation:true,code:'invalid_history'});
}
function exact(obj,fields){
 check(obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===fields.length&&fields.every(k=>Object.hasOwn(obj,k)));
}
const time=x=>Number.isSafeInteger(x)&&x>=1577836800000&&x<4102444800000;
const flag=x=>x===null||typeof x==='boolean';
const amount=x=>Number.isFinite(x)&&x>=0&&x<=1e7;
function validateGroups(groups){
 exact(groups,dimensions);
 for(const d of dimensions){
  const g=groups[d];
  exact(g,['state','rows']);
  check(['present','missing','empty','invalid'].includes(g.state));
  check(Array.isArray(g.rows)&&g.rows.length<=128&&(g.state==='present')===(g.rows.length>0));
  const keys=new Set();
  for(const row of g.rows){
   exact(row,['key','basis_points']);
   const k=row.key;
   check(typeof k==='string'&&k.length<=64&&
    (d==='model'?/^[a-z0-9][a-z0-9._-]{0,63}$/:/^[a-z][a-z0-9_-]{0,47}$/).test(k));
   check(!keys.has(k)&&amount(row.basis_points));
   keys.add(k);
  }
 }
}
export function validateHistory(data,now=Date.now()){
 exact(data,envelope);
 check(time(data.observed_at)&&data.observed_at<=now+30000&&time(data.data_as_of)&&data.data_as_of<=data.observed_at+300000);
 check(data.coverage_start===null||time(data.coverage_start));
 check(flag(data.coverage_complete)&&flag(data.approximate));
 const tolerance=data.boundary_tolerance_seconds;
 check(tolerance===null||Number.isFinite(tolerance)&&tolerance>=0&&tolerance<=86400);
 check(Array.isArray(data.periods)&&data.periods.length>0&&data.periods.length<=256);
 for(const p of data.periods){
  exact(p,windowFields);
  check([300,10080].includes(p.window_minutes)&&time(p.starts_at)&&time(p.ends_at)&&p.ends_at>p.starts_at);
  check(flag(p.accounting_complete)&&(p.used_basis_points===null||amount(p.used_basis_points)));
  validateGroups(p.breakdowns);
 }
 return data;
}
export function historyBatches(data){
 validateHistory(data);
 const encoder=new TextEncoder();
 const size=x=>encoder.encode(JSON.stringify(x)).length;
 const overhead=size({...data,periods:[]});
 const batches=[];
 let periods=[],bytes=overhead;
 for(const p of data.periods){
  const n=size(p)+1;
  check(overhead+n<=HISTORY_LIMIT);
  if(bytes+n>HISTORY_LIMIT){
   batches.push({...data,periods});
   periods=[];bytes=overhead;
  }
  periods.push(p);bytes+=n;
 }
 batches.push({...data,periods});
 return batches;
}
