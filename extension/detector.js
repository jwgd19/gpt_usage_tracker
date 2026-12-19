(function(root){
 const STOP_SELECTOR=[
  'button[data-testid="stop-button"]',
  'form button[aria-label="Stop streaming" i]',
  'form button[aria-label="Stop generating" i]',
  'form button[aria-label="停止生成"]'
 ].join(', ');

 function createDetector({
  tabKey,
  onEvent,
  settleMs=400,
  cancelWindowMs=5000,
  now=()=>Date.now(),
  makeId=()=>crypto.randomUUID(),
  schedule=(fn,ms)=>setTimeout(fn,ms),
  cancelSchedule=id=>clearTimeout(id)
 }){
  let activeRunId=null;
  let cancelAt=0;
  let finishTimer=null;

  function clearTimer(){
   if(finishTimer!==null){
    cancelSchedule(finishTimer);
    finishTimer=null;
   }
  }

  function emit(kind,runId){
   const ev={
    event_id:makeId(),
    kind,
    tab_key:tabKey,
    run_id:runId,
    client_at:Math.floor(now())
   };
   onEvent(ev);
   return ev;
  }

  function markCancelClick(){
   if(activeRunId!==null)cancelAt=now();
  }

  function observe(isStopping){
   if(isStopping){
    clearTimer();
    if(activeRunId===null){
     activeRunId=makeId();
     cancelAt=0;
     emit('gen_start',activeRunId);
    }
    return;
   }
   if(activeRunId!==null&&finishTimer===null){
    finishTimer=schedule(()=>{
     finishTimer=null;
     if(activeRunId===null)return;
     const runId=activeRunId;
     const cancelled=cancelAt>0&&(now()-cancelAt)<=cancelWindowMs;
     activeRunId=null;
     cancelAt=0;
     emit(cancelled?'gen_cancel':'gen_end',runId);
    },settleMs);
   }
  }

  function reset(){
   clearTimer();
   activeRunId=null;
   cancelAt=0;
  }

  function dispose(){
   clearTimer();
   if(activeRunId===null)return null;
   const runId=activeRunId;
   activeRunId=null;
   cancelAt=0;
   return emit('gen_cancel',runId);
  }

  return {
   observe,
   markCancelClick,
   reset,
   dispose,
   isGenerating(){return activeRunId!==null}
  };
 }

 root.__gpttrackerDetector={STOP_SELECTOR,createDetector};
})(globalThis);
