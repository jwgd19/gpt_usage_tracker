import {DatabaseSync} from 'node:sqlite';
import {readTransaction,createWebClassifier,SCHEMA_VERSION} from './store.mjs';
import {officialWindows} from './official.mjs';
import {dimensions} from './extension/history-schema.mjs';

export const RULES='3B.1.1';
const minute=60000;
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

function grade(r){
 const review=[],display=[],colGaps=[],metaNotes=[];
 if(r.overlap_review)review.push('窗口重叠');
 if(r.reset_review)review.push('重置时间不符');
 if(r.model_conflict)review.push(r.model_conflict);
 if(r.surface_gap_bp!=null&&Math.abs(r.surface_gap_bp)>0.01)review.push('来源合计偏差');
 if(r.surface_state==='invalid')review.push('来源格式异常');
 if(r.breaks)review.push('采集或日志中断');
 if(r.used_basis_points==null)display.push('官方用量缺失');
 if(!r.closed)display.push('未到窗口截止');
 if(r.accounting_complete!==1)display.push('记账未确认');
 if(r.desktop_pp==null)display.push('桌面分项缺失');
 if(!r.events)display.push('无本机增量');
 else if(!(r.weighted_tokens>0))display.push('缺少可比工作量');
 if(r.coverage_complete!==1||r.coverage_start==null||r.coverage_start>r.starts_at)metaNotes.push('官方覆盖有限');
 if(r.rpc_count===0)colGaps.push('无同窗 RPC');
 else if(r.reset_review==null||r.rpc_max_gap_min>35)colGaps.push('RPC 覆盖不足');
 if(r.web_coverage!==1)colGaps.push('网页覆盖不足');
 if(r.web_status==='web_active')colGaps.push('观察到网页活动');
 if(r.web_status==='unknown'&&r.web_coverage===1)colGaps.push('网页状态不确定');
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
  collection_gaps:colGaps.join(' · '),metadata_notes:metaNotes.join(' · ')};
}

function prepare(db){
 const usage=db.prepare(`SELECT at,model,effort,speed,input,cached,output,reasoning,cache_write,quality,price_version,standard_usd
 FROM costs WHERE at>=? AND at<? ORDER BY at`);
 const rpc=db.prepare("SELECT at,used,reset FROM samples WHERE source='rpc' AND minutes=? AND at>=? AND at<? ORDER BY at");
 const groups=db.prepare('SELECT dimension,key,basis_points FROM official_window_breakdowns WHERE snapshot_id=? ORDER BY dimension,basis_points DESC,key');
 const revisions=db.prepare('SELECT count(*) n FROM official_window_snapshots WHERE window_minutes=? AND starts_at=?');
 const gaps=db.prepare("SELECT at FROM health WHERE at>=? AND at<? AND (kind IN ('clock_gap','stop','previous_exit_unclean','scan_failed','counter_reset','invalid_delta') OR kind LIKE 'scan_errors_%')");
 const web=createWebClassifier(db.prepare('SELECT at,client_at,kind,generating,run_id FROM web_events ORDER BY at').iterate(),
  db.prepare("SELECT at,kind FROM health WHERE kind IN ('clock_gap','stop','previous_exit_unclean')").iterate());
 return function analyze(window){
  const {prev_end,next_start,content_hash,...r}=window;
  const {window_minutes:m,starts_at:a,ends_at:end,data_as_of:cutoff}=r;
  const b=Math.max(a,Math.min(end,cutoff));
  r.analyzed_until=b;
  r.closed=end<=cutoff;
  r.revisions=revisions.get(m,a).n;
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
  const interruptions=gaps.all(a,b).map(x=>x.at);
  r.breaks=interruptions.length;
  // Existing classifier uses (start,end]; translate integer timestamps to [a,b).
  r.web_status=b>a?web.classify(a-1,b-1):'unknown';
  const spans=web.coverage(a,b);
  r.web_coverage=ratio(sum(spans,([lo,hi])=>hi-lo),b-a);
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
   const windows=officialWindows(db).all();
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
