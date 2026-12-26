import {DatabaseSync} from 'node:sqlite';
import {readTransaction,createWebClassifier,SCHEMA_VERSION,HEARTBEAT_TIMEOUT_MS} from './store.mjs';
import {officialWindows} from './official.mjs';
import {dimensions} from './extension/history-schema.mjs';

export const RULES='3B.1.3';
const minute=60000;
const maxRpcGap=35*minute;
const sum=(rows,fn)=>rows.reduce((v,r)=>v+fn(r),0);
const total=(rows,fn)=>rows.length&&rows.every(r=>Number.isFinite(fn(r)))?sum(rows,fn):null;
const unique=(rows,k)=>[...new Set(rows.map(r=>r[k]??'未知'))].sort().join(' / ');
const ratio=(x,y)=>x!=null&&y>0?x/y:null;
const label=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9_.:+-]{0,79}$/i.test(x)?x:null;

// Universal base weighted tokens (1 uncached input = 1, cached = 0.05, output incl. reasoning = 5).
// Applies no assumed cross-model multiplier so model ratios stay empirically measurable.
function baseWeighted(r){
 if(!r.model||r.quality==='aggregate'||r.cache_write>0||
    ![r.input,r.cached,r.output].every(n=>Number.isSafeInteger(n)&&n>=0)||r.cached>r.input)return null;
 return (r.input-r.cached)+0.05*r.cached+5*r.output;
}

// Fixed reference weights for pure GPT-6.3 Astra long-context comparison ($8 / $0.4 / $40 per M).
function flat(r){
 if(r.model!=='gpt-6.3-astra')return null;
 const w=baseWeighted(r);
 return w==null?null:w/125000;
}

function summarize(rows){
 const api=total(rows,r=>r.standard_usd),fixed=total(rows,flat);
 const weighted_tokens=total(rows,baseWeighted);
 const input=total(rows,r=>r.input),cached=total(rows,r=>r.cached);
 const long=rows.filter(r=>r.input>272000);
 const byModel=new Map();
 for(const r of rows){
  const m=r.model??'unknown';
  const cur=byModel.get(m)??{events:0,weighted:0,valid:true};
  cur.events++;
  const w=baseWeighted(r);
  if(w==null)cur.valid=false;else cur.weighted+=w;
  byModel.set(m,cur);
 }
 const model_work=[...byModel.entries()]
  .map(([m,v])=>[m,v.valid?v.weighted:null,v.events])
  .sort((a,b)=>(b[1]??-1)-(a[1]??-1)||b[2]-a[2]||a[0].localeCompare(b[0]));
 const model_mix=!rows.length?'none':model_work.length>1?'mixed':model_work[0][0]==='unknown'?'unknown':'pure';
 const primary_model=model_mix==='none'?null:model_work[0][0];
 const primary_model_share=model_mix==='pure'?1:model_mix==='mixed'?ratio(model_work[0][1],weighted_tokens):null;
 return {
  summary:{
   events:rows.length,models:unique(rows,'model'),efforts:unique(rows,'effort'),speeds:unique(rows,'speed'),
   model_mix,primary_model,primary_model_share,weighted_tokens,
   input,cached,uncached:input!=null&&cached!=null?input-cached:null,
   output:total(rows,r=>r.output),reasoning:total(rows,r=>r.reasoning),cache_share:ratio(cached,input),
   long_events:long.length,long_share:ratio(long.length?total(long,flat):0,fixed),
   initial:rows.filter(r=>r.quality==='initial').length,aggregate:rows.filter(r=>r.quality==='aggregate').length,
   cache_write_missing:rows.filter(r=>r.cache_write==null).length,
   unpriced:rows.filter(r=>r.standard_usd==null).length,price_version:unique(rows,'price_version'),
   api_usd:api,fixed_work:fixed
  },
  model_work
 };
}

// Official model totals include all surfaces. They bound a desktop attribution
// but cannot identify its exact intersection with any other surface.
function checkModel(r,models,work){
 if(!(r.desktop_pp>0)||!r.events)return null;
 if(r.model_mix!=='pure'&&!(r.model_mix==='mixed'&&r.pure_desktop))return null;
 if(r.model_state!=='present'||r.model_gap_bp==null)return '模型明细不可核验';
 if(Math.abs(r.model_gap_bp)>0.01)return '模型合计偏差';
 const totals=new Map(models);
 if(r.model_mix==='mixed'){
  const local=new Set(work.filter(([,w])=>w>0).map(([m])=>m));
  if([...local].some(m=>!(totals.get(m)>0))||models.some(([m,bp])=>bp>0&&!local.has(m)))
   return '纯桌面模型集合不符';
  return null;
 }
 const bp=totals.get(r.primary_model);
 if(bp==null)return '官方未列本机模型';
 const desktop=r.desktop_pp*100;
 // At most 1 basis point and 1% of the desktop amount, whichever is smaller.
 if(desktop-bp>Math.min(1,desktop*0.01)+1e-9)return '桌面扣点超出官方模型总量';
 return null;
}

// Fold only isolated pairs with independent revisions. Preserve genuine
// overlaps, ambiguous chains and early resets for manual review.
export function reconcile(rows,coexist){
 const out=[];
 for(const minutes of [300,10080]){
  const list=rows.filter(x=>x.window_minutes===minutes).sort((a,b)=>a.starts_at-b.starts_at);
  const close=(a,b)=>a&&b&&b.starts_at-a.starts_at<=60000;
  let end=0;
  for(let i=0;i<list.length;i++){
   const a=list[i],b=list[i+1];
   let r={...a,shift_ms:0,prior_start:null,prior_snapshot:null};
   if(close(a,b)&&!close(list[i-1],a)&&!close(b,list[i+2])){
    const tol=1000*Math.min(60,a.boundary_tolerance_seconds??0,b.boundary_tolerance_seconds??0);
    const full=x=>Math.abs(x.ends_at-x.starts_at-minutes*minute)<=tol;
    if(tol>0&&b.starts_at-a.starts_at<=tol&&Math.abs(a.ends_at-b.ends_at)<=tol&&full(a)&&full(b)&&
       a.data_as_of!==b.data_as_of&&!coexist(minutes,a.starts_at,b.starts_at)){
     const [latest,old]=a.data_as_of>b.data_as_of?[a,b]:[b,a];
     r={...latest,shift_ms:latest.starts_at-old.starts_at,prior_start:old.starts_at,prior_snapshot:old.snapshot_id};
     i++;
    }
   }
   r.overlap_review=Number(end>r.starts_at||list[i+1]?.starts_at<r.ends_at);
   end=Math.max(end,r.ends_at);
   out.push(r);
  }
 }
 return out.sort((a,b)=>a.starts_at-b.starts_at||a.window_minutes-b.window_minutes);
}

// Measure the guarded span independently from the actual samples enclosing
// the token events. Clipping a long gap must not turn it into good coverage.
function activityRpc(r,local,samples,interruptions){
 const {active_start:lo,active_end:hi}=r;
 const result={active_rpc_count:null,active_rpc_max_gap_min:null,
  rpc_before_activity:null,rpc_after_activity:null,rpc_bracket_max_gap_min:null,
  active_rpc_ok:null,active_rpc_reason:null};
 if(!local.length)return result;
 const first=local[0].at,last=local.at(-1).at;
 const before=samples.findLastIndex(p=>p.at<first);
 const after=samples.findIndex(p=>p.at>last);
 const active=samples.filter(p=>p.at>=lo&&p.at<hi);
 const start=samples[before]?.at??null,stop=samples[after]?.at??null;
 result.rpc_before_activity=start;
 result.rpc_after_activity=stop;
 result.active_rpc_count=active.length;
 if(active.length){
  let prev=lo,max=0;
  for(const p of active){max=Math.max(max,p.at-prev);prev=p.at}
  result.active_rpc_max_gap_min=Math.max(max,hi-prev)/minute;
 }
 const reasons=[];
 if(!samples.length)reasons.push('无同窗 RPC');
 else{
  if(start==null)reasons.push('首条增量前无同窗 RPC');
  if(stop==null)reasons.push('末条增量后无同窗 RPC');
  if(!active.length)reasons.push('活动段内无 RPC');
  if(result.active_rpc_max_gap_min>maxRpcGap/minute)reasons.push('活动段 RPC 间隔过长');
 }
 if(start!=null&&stop!=null){
  const chain=samples.slice(before,after+1);
  let max=0;
  for(let i=1;i<chain.length;i++)max=Math.max(max,chain[i].at-chain[i-1].at);
  result.rpc_bracket_max_gap_min=max/minute;
  if(max>maxRpcGap&&!(result.active_rpc_max_gap_min>maxRpcGap/minute))reasons.push('前后快照间采样间隔过长');
  if(interruptions.some(t=>t>=start&&t<=stop))reasons.push('前后快照间有中断');
  const resets=chain.map(p=>p.reset);
  if(r.reset_review!==0||resets.some(v=>!Number.isFinite(v))||Math.max(...resets)-Math.min(...resets)>5)
   reasons.push('无法确认同一重置窗口');
  if(chain.some((p,i)=>i>0&&p.used<chain[i-1].used))reasons.push('活动期间账户用量回落');
 }
 result.active_rpc_ok=reasons.length===0;
 result.active_rpc_reason=reasons.join(' · ')||null;
 return result;
}

function grade(r){
 const review=[],display=[],colGaps=[],metaNotes=[];
 const notes=[];
 if(r.shift_ms)notes.push('起止漂移已归并');
 if(r.approximate===1)notes.push('官方近似值');
 if(r.overlap_review)review.push('窗口重叠');
 if(r.reset_review)review.push('重置时间不符');
 if(r.model_conflict)review.push(r.model_conflict);
 if(r.surface_gap_bp!=null&&Math.abs(r.surface_gap_bp)>0.01)review.push('来源合计偏差');
 if(r.surface_state==='invalid')review.push('来源格式异常');
 if(r.critical_breaks)review.push('采集或日志中断');
 if(r.outside_breaks)notes.push('活动段外有中断');
 if(r.used_basis_points==null)display.push('官方用量缺失');
 if(!r.closed)display.push('未到窗口截止');
 if(r.accounting_complete!==1)display.push('记账未确认');
 if(r.desktop_pp==null)display.push('桌面分项缺失');
 if(!r.events)display.push('无本机增量');
 else if(!(r.weighted_tokens>0))display.push('缺少可比工作量');
 if(r.coverage_complete!==1)notes.push('整批历史覆盖未确认');
 if(r.coverage_complete==null||r.coverage_start==null||r.coverage_start>r.starts_at)metaNotes.push('窗口覆盖未确认');
 if(r.rpc_max_gap_min>maxRpcGap/minute)notes.push('整窗 RPC 间隔超过 35 分钟');
 if(r.active_rpc_reason)colGaps.push(r.active_rpc_reason);
 if(r.web_coverage!==1)notes.push('整窗网页覆盖不足');
 if(r.events&&r.active_web_coverage!==1)colGaps.push('活动段网页覆盖不足');
 if(r.web_status==='web_active')notes.push('整窗观察到网页活动');
 if(r.active_web_status==='web_active')colGaps.push('活动段观察到网页活动');
 if(r.active_web_status==='unknown'&&r.active_web_coverage===1)colGaps.push('活动段网页状态不确定');
 if(r.unknown_pp>0)colGaps.push('含未归因消耗');
 if(r.model_mix==='mixed')metaNotes.push('多模型混合');
 if(r.initial)metaNotes.push('含初始累计');
 if(r.aggregate)metaNotes.push('含聚合记录');
 if(r.cache_write_missing)metaNotes.push('缓存写入未报告');
 if(r.edge_events==null)metaNotes.push('边界容差未知');
 if(r.edge_events)colGaps.push('边界附近有增量');
 if(r.efforts.includes('/')||r.efforts.includes('未知'))metaNotes.push('推理档混合或未知');
 if(r.speeds.includes('/')||r.speeds.includes('未知'))metaNotes.push('速度混合或未知');
 if(r.price_version.includes('/'))metaNotes.push('定价版本混合');
 const explore=[...colGaps,...metaNotes];
 const reasons=[...review,...display,...explore];
 return {bucket:review.length?'review':display.length?'display':explore.length?'explore':'candidate',
  primary_reason:reasons[0]??'通过初筛',reasons:reasons.join(' · '),
  collection_gaps:colGaps.join(' · '),metadata_notes:metaNotes.join(' · '),context_notes:notes.join(' · ')};
}

function prepare(db){
 const usage=db.prepare(`SELECT at,model,effort,speed,input,cached,output,reasoning,cache_write,quality,price_version,standard_usd
 FROM costs WHERE at>=? AND at<? ORDER BY at`);
 const rpc=db.prepare("SELECT at,used,reset FROM samples WHERE source='rpc' AND minutes=? AND at>=? AND at<? ORDER BY at");
 const groups=db.prepare('SELECT dimension,key,basis_points FROM official_window_breakdowns WHERE snapshot_id=? ORDER BY dimension,basis_points DESC,key');
 const revisions=db.prepare('SELECT count(*) n FROM official_window_snapshots WHERE window_minutes=? AND starts_at=?');
 const gaps=db.prepare("SELECT at,kind FROM health WHERE at>=? AND at<? AND (kind IN ('clock_gap','stop','previous_exit_unclean','scan_failed','counter_reset','invalid_delta') OR kind LIKE 'scan_errors_%')");
 const web=createWebClassifier(db.prepare('SELECT at,client_at,kind,generating,run_id FROM web_events ORDER BY at').iterate(),
  db.prepare("SELECT at,kind FROM health WHERE kind IN ('clock_gap','stop','previous_exit_unclean')").iterate());
 return function analyze(window){
  const {prev_end,next_start,content_hash,...r}=window;
  const {window_minutes:m,starts_at:a,ends_at:end,data_as_of:cutoff}=r;
  const b=Math.max(a,Math.min(end,cutoff));
  r.analyzed_until=b;
  r.closed=end<=cutoff;
  r.revisions=revisions.get(m,a).n+(r.prior_start==null?0:revisions.get(m,r.prior_start).n);
  const breakdown={};
  const all=groups.all(r.snapshot_id);
  for(const dim of dimensions){
   const pairs=all.filter(x=>x.dimension===dim).map(x=>[label(x.key)??'unknown',x.basis_points]);
   breakdown[dim]=pairs;
   r[dim+'_gap_bp']=pairs.length&&r.used_basis_points!=null?r.used_basis_points-sum(pairs,x=>x[1]):null;
  }
  const surface=key=>{const n=breakdown.surface.find(x=>x[0]===key)?.[1];return n==null?null:n/100};
  r.desktop_pp=surface('desktop_app');
  r.unknown_pp=surface('unknown');
  r.pure_desktop=Boolean(r.used_basis_points>0&&r.desktop_pp!=null&&r.surface_state==='present'&&
   Math.abs(r.desktop_pp*100-r.used_basis_points)<=0.01&&(r.surface_gap_bp==null||Math.abs(r.surface_gap_bp)<=0.01));
  const tolerance=Math.round(1000*(r.boundary_tolerance_seconds??0));
  const nearby=usage.all(a-tolerance,Math.min(b+tolerance,cutoff));
  for(const row of nearby)for(const k of ['model','effort','speed','price_version'])row[k]=label(row[k]);
  const local=nearby.filter(x=>x.at>=a&&x.at<b);
  const {summary,model_work}=summarize(local);
  Object.assign(r,summary);
  r.model_conflict=checkModel(r,breakdown.model,model_work);
  r.fixed_pp_per_unit=r.model_conflict?null:ratio(r.desktop_pp,r.fixed_work);
  r.api_pp_per_usd=r.model_conflict?null:ratio(r.desktop_pp,r.api_usd);
  const inner=local.filter(x=>x.at>=a+tolerance&&x.at<b-tolerance);
  r.edge_events=r.boundary_tolerance_seconds==null?null:nearby.length-inner.length;
  r.inner_work=r.edge_events==null?null:inner.length?total(inner,flat):local.length?0:null;
  r.outer_work=r.edge_events==null?null:total(nearby,flat);
  const samples=rpc.all(m,a,b);
  r.rpc_count=samples.length;
  let last=a,maxGap=0;
  for(const point of samples){maxGap=Math.max(maxGap,point.at-last);last=point.at}
  r.rpc_max_gap_min=samples.length?Math.max(maxGap,b-last)/minute:null;
  const faults=gaps.all(a,b);
  const interruptions=faults.map(x=>x.at);
  r.breaks=interruptions.length;
  // Outside downtime is contextual unless it breaks the RPC bracket.
  // Log integrity faults anywhere in the window still require review.
  const guard=Math.max(HEARTBEAT_TIMEOUT_MS,tolerance);
  const lo=local.length?Math.max(a,local[0].at-guard):null;
  const hi=local.length?Math.min(b,local.at(-1).at+guard+1):null;
  r.active_start=lo;r.active_end=hi;
  r.outside_breaks=faults.filter(x=>lo!=null&&(x.at<lo||x.at>=hi)&&
    ['clock_gap','stop','previous_exit_unclean'].includes(x.kind)).length;
  r.critical_breaks=r.breaks-r.outside_breaks;
  Object.assign(r,activityRpc(r,local,samples,interruptions));
  // Existing classifier uses (start,end]; translate integer timestamps to [a,b).
  r.web_status=b>a?web.classify(a-1,b-1):'unknown';
  const spans=web.coverage(a,b);
  r.web_coverage=ratio(sum(spans,([lo,hi])=>hi-lo),b-a);
  r.active_web_coverage=lo==null?null:ratio(sum(spans,([s,e])=>Math.max(0,Math.min(hi,e)-Math.max(lo,s))),hi-lo);
  r.active_web_status=lo==null?null:web.classify(lo-1,hi-1);
  Object.assign(r,grade(r));

  // Fixed-width bins preserve the unobserved tail of an open window.
  const bins=Array.from({length:60},(_,i)=>{
   const start=a+Math.floor((end-a)*i/60),stop=Math.min(b,a+Math.floor((end-a)*(i+1)/60));
   return [null,stop>start?web.classify(start-1,stop-1):null];
  });
  for(const u of local){
   const bin=bins[Math.min(59,Math.floor(60*(u.at-a)/(end-a)))];
   bin[0]=(bin[0]??0)+u.input+u.output;
  }
  return {row:r,breakdown,model_work,bins,interruptions,rpc:samples.map(x=>[x.at,x.used,x.reset])};
 };
}

export function analyzeDatabase(file){
 const db=new DatabaseSync(file,{readOnly:true});
 try{
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=3000');
  return readTransaction(db,()=>{
   if(db.prepare('PRAGMA user_version').get().user_version!==SCHEMA_VERSION)throw Error('需要已升级的 v3 数据库。请先检查采集器版本。');
   const together=db.prepare(`SELECT 1 FROM official_window_snapshots a JOIN official_window_snapshots b
    ON a.window_minutes=b.window_minutes AND a.observed_at=b.observed_at AND a.data_as_of=b.data_as_of
    WHERE a.window_minutes=? AND a.starts_at=? AND b.starts_at=? LIMIT 1`);
   const windows=reconcile(officialWindows(db).all(),(...args)=>together.get(...args));
   const analyze=prepare(db);
   const latest=db.prepare("SELECT at,used,reset FROM samples WHERE source='rpc' AND minutes=? ORDER BY at DESC LIMIT 1");
   return {rules:RULES,generated:Date.now(),zone:Intl.DateTimeFormat().resolvedOptions().timeZone,
    rpc:{300:latest.get(300)??null,10080:latest.get(10080)??null},
    cutoff:db.prepare('SELECT max(data_as_of) t FROM official_window_snapshots').get().t,
    synced:db.prepare('SELECT max(received_at) t FROM official_window_snapshots').get().t,
    local:db.prepare('SELECT max(at) t FROM usage').get().t,
    windows:windows.map(analyze)};
  });
 }finally{db.close()}
}
