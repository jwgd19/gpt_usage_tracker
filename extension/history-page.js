// MAIN world. No extension API, credentials or network requests of our own.
(()=>{
 const origin='https://chatgpt.com';
 const path='/backend-api/wham/usage/plan_limit_history';
 const maxBytes=256*1024;
 const inUsage=()=>location.origin===origin&&/^\/settings\/usage\/?$/.test(location.pathname);
 let setting,ready;
 const initial=new Promise(resolve=>{ready=resolve});
 window.addEventListener('message',e=>{
  if(e.source!==window||e.origin!==origin||e.data?.type!=='gpttracker:mode')return;
  if(typeof e.data.enabled!=='boolean'||typeof e.data.generation!=='string')return;
  setting={enabled:e.data.enabled,generation:e.data.generation};
  ready(setting);
 });
 window.postMessage({type:'gpttracker:ready'},origin);

 function timestamp(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value))return null;
  const at=Date.parse(value);
  return Number.isFinite(at)?at:null;
 }
 const flag=x=>typeof x==='boolean'?x:null;
 const number=x=>Number.isFinite(x)&&x>=0?x:null;
 function group(groups,d){
  const invalid={state:'invalid',rows:[]};
  if(groups==null)return {state:'missing',rows:[]};
  if(!Array.isArray(groups))return invalid;
  const found=groups.filter(g=>g?.dimension===d);
  if(!found.length)return {state:'missing',rows:[]};
  const input=found[0].rows;
  if(found.length!==1||!Array.isArray(input)||input.length>128)return invalid;
  const rows=[],seen=new Set();
  for(const r of input){
   const k=r?.key;
   if(typeof k!=='string'||k.length>64||seen.has(k)||number(r.basis_points)===null)return invalid;
   if(!(d==='model'?/^[a-z0-9][a-z0-9._-]{0,63}$/:/^[a-z][a-z0-9_-]{0,47}$/).test(k))return invalid;
   seen.add(k);
   rows.push({key:k,basis_points:r.basis_points});
  }
  return {state:rows.length?'present':'empty',rows};
 }
 function filter(raw,observed_at){
  if(!Array.isArray(raw?.periods)||!raw.periods.length||raw.periods.length>256)return null;
  const periods=raw.periods.map(p=>({
   starts_at:timestamp(p.starts_at),ends_at:timestamp(p.ends_at),
   window_minutes:number(p.window_minutes),accounting_complete:flag(p.accounting_complete),
   used_basis_points:number(p.used_basis_points),
   breakdowns:Object.fromEntries(['surface','model','turn_trigger','thread_source'].map(d=>[d,group(p.breakdowns,d)]))
  }));
  return {observed_at,data_as_of:timestamp(raw.data_as_of),coverage_start:timestamp(raw.coverage_start),
   approximate:flag(raw.approximate),coverage_complete:flag(raw.coverage_complete),
   boundary_tolerance_seconds:number(raw.boundary_tolerance_seconds),periods};
 }
 async function capture(copy,mode,observed){
  const reader=copy.body.getReader();
  try{
   let config=mode;
   if(!config){
    let timer;
    try{config=await Promise.race([initial,new Promise(r=>{timer=setTimeout(r,2000)})])}
    finally{clearTimeout(timer)}
   }
   if(!config?.enabled||config.generation!==setting?.generation||!setting.enabled)return;
   const decoder=new TextDecoder();
   let bytes=0,text='';
   for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    bytes+=value.byteLength;
    if(bytes>maxBytes||!setting.enabled||setting.generation!==config.generation)return;
    text+=decoder.decode(value,{stream:true});
   }
   if(!inUsage()||!setting.enabled||config.generation!==setting.generation)return;
   const payload=filter(JSON.parse(text+decoder.decode()),observed);
   if(payload)window.postMessage({type:'gpttracker:history',generation:config.generation,payload},origin);
  }finally{reader.cancel().catch(()=>{});}
 }
 function matches(url){
  const parsed=new URL(url,location.href);
  return parsed.origin===origin&&parsed.pathname===path;
 }
 const original=window.fetch;
 window.fetch=function(input,init){
  const promise=Reflect.apply(original,this,arguments);
  try{
   if(setting?.enabled===false||!inUsage())return promise;
   const request=input instanceof Request;
   if((init?.method??(request?input.method:'GET')).toUpperCase()!=='GET'||!matches(request?input.url:input))return promise;
   const mode=setting;
   promise.then(response=>{
    if(setting?.enabled===false||!inUsage()||response.status!==200||!matches(response.url))return;
    if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||''))return;
    if(Number(response.headers.get('content-length'))>maxBytes)return;
    return capture(response.clone(),mode,Date.now());
   }).catch(()=>{});
  }catch{/* Observation must never affect the page's fetch. */}
  return promise;
 };
})();
