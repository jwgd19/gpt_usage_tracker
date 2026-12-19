import {historyBatches} from './history-schema.mjs';
import {normalizeConfig} from './logic.js';

// Keep this queue separate from activity delivery. A failed archive upload
// must not block tab pings, and a popup change cancels outstanding work.
let sequence=Promise.resolve(),pending;
const serialize=fn=>(sequence=sequence.then(fn,fn));
const update=async patch=>{
 const {historyStatus={}}=await chrome.storage.local.get('historyStatus');
 await chrome.storage.local.set({historyStatus:{...historyStatus,...patch}});
};
export function resetHistory(clearStatus){
 pending?.abort();
 return serialize(async()=>{
  await chrome.storage.session.set({historyQueue:[]});
  if(clearStatus)await chrome.storage.local.set({historyStatus:{}});
  else await update({queued:0,error:null});
 });
}
export function syncHistory(msg){
 return serialize(async()=>{
  const {config,epoch='initial',historyEpoch='initial',historyEnabled=true}=await chrome.storage.local.get(['config','epoch','historyEpoch','historyEnabled']);
  const cfg=normalizeConfig(config||{});
  if(!cfg.valid||!historyEnabled)return;
  if(msg&&(msg.epoch!==epoch||msg.historyEpoch!==historyEpoch))return;
  const {historyQueue=[]}=await chrome.storage.session.get('historyQueue');
  const queue=historyQueue.filter(q=>q.epoch===epoch&&q.historyEpoch===historyEpoch);
  if(msg){
   let batches;
   try{batches=historyBatches(msg.payload)}
   catch{return update({error:'历史结构或大小异常，未保存'})}
   if(queue.length+batches.length>24)return update({error:'历史队列已满，请连接后刷新 Usage'});
   for(const data of batches)queue.push({epoch,historyEpoch,data});
   await chrome.storage.session.set({historyQueue:queue});
   await update({queued:queue.length});
  }
  while(queue.length){
   const current=await chrome.storage.local.get(['epoch','historyEpoch','historyEnabled']);
   if(current.historyEnabled===false||(current.epoch??'initial')!==epoch||(current.historyEpoch??'initial')!==historyEpoch)return;
   const data=queue[0].data;
   pending=new AbortController();
   let status;
   try{
    const res=await fetch('http://127.0.0.1:'+cfg.port+'/v1/official-history',{
     method:'POST',redirect:'error',credentials:'omit',
     headers:{Authorization:'Bearer '+cfg.token,'Content-Type':'application/json'},
     body:JSON.stringify(data),signal:AbortSignal.any([pending.signal,AbortSignal.timeout(4000)])
    });
    status=res.status;
    if(status===200){
     const result=await res.json();
     if(!result.ok||result.accepted+result.duplicates!==data.periods.length)throw Error();
    }
   }catch{
    return update({error:'历史同步中断，稍后重试'});
   }finally{pending=null}
   if(status!==200&&![400,413,415].includes(status)){
    return update({error:'历史同步 HTTP '+status+'，已保留队列'});
   }
   queue.shift();
   await chrome.storage.session.set({historyQueue:queue});
   if(status!==200)return update({queued:queue.length,error:'历史批次被拒绝 HTTP '+status});
   const {historyStatus={}}=await chrome.storage.local.get('historyStatus');
   const latest=data.data_as_of>=(historyStatus.cutoff||0);
   await update({synced:Date.now(),queued:queue.length,error:null,...(latest?{
    cutoff:data.data_as_of,complete:data.coverage_complete,approximate:data.approximate
   }:{})});
  }
 });
}
