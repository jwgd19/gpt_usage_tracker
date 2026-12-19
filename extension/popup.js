const badge=document.getElementById('badge');
const badgeText=document.getElementById('badgeText');
const lastBeat=document.getElementById('lastBeat');
const activeTabs=document.getElementById('activeTabs');
const queueSize=document.getElementById('queueSize');
const errMsg=document.getElementById('errMsg');
const portInput=document.getElementById('port');
const tokenInput=document.getElementById('token');
const toggleBtn=document.getElementById('toggleToken');
const pingBtn=document.getElementById('pingNow');
const form=document.getElementById('cfgForm');

const LABELS={
 connected:'已连接',
 unconfigured:'未配置密钥',
 auth_error:'密钥无效',
 offline:'未连上监测器'
};

function renderStatus(status={}){
 const state=status.state||'unconfigured';
 badge.className='badge '+state;
 badgeText.textContent=LABELS[state]||'未知';
 lastBeat.textContent=status.lastHeartbeatAt?new Date(status.lastHeartbeatAt).toLocaleTimeString():'暂无';
 const tabs=status.activeTabs??0;
 activeTabs.textContent=status.lostTabs?tabs+' 个，失联 '+status.lostTabs:tabs>0?tabs+' 个':'0（旧标签请刷新）';
 const q=status.queueSize??0,dropped=status.droppedCount??0;
 queueSize.textContent=dropped>0?`${q} / 丢弃 ${dropped}（存在缺口）`:String(q);
 errMsg.textContent=status.lastError||'';
}

const historyToggle=document.getElementById('historyEnabled');
function renderHistory(enabled,h={}){
 historyToggle.checked=enabled;
 historyToggle.disabled=false;
 for(const id of ['synced','cutoff'])document.getElementById(id).textContent=h[id]?new Date(h[id]).toLocaleString():'暂无';
 const coverage=h.complete===true?'覆盖完整':h.complete===false?'覆盖不完整':'覆盖未知';
 const info=h.synced?coverage+(h.approximate===true?' · 近似值':''):'请打开或刷新 Usage → Analytics';
 document.getElementById('historyNote').textContent=enabled?[info,h.queued?'待发送 '+h.queued:'',h.error].filter(Boolean).join(' · '):'已关闭，不影响网页活动标记';
}
historyToggle.addEventListener('change',async()=>{
 historyToggle.disabled=true;
 await chrome.runtime.sendMessage({type:'set_history',enabled:historyToggle.checked});
 const state=await chrome.runtime.sendMessage({type:'get_state'});
 renderHistory(state.historyEnabled,state.historyStatus);
});
chrome.storage.onChanged.addListener((changes,area)=>{
 if(area==='local'&&changes.historyStatus)renderHistory(historyToggle.checked,changes.historyStatus.newValue);
});
chrome.runtime.sendMessage({type:'get_state'}).then(res=>{
 if(!res)return;
 portInput.value=String(res.config?.port??47821);
 tokenInput.value=res.config?.token??'';
 renderStatus(res.status);
 renderHistory(res.historyEnabled,res.historyStatus);
});

toggleBtn.addEventListener('click',()=>{
 const hidden=tokenInput.type==='password';
 tokenInput.type=hidden?'text':'password';
 toggleBtn.textContent=hidden?'隐藏':'显示';
});

form.addEventListener('submit',async e=>{
 e.preventDefault();
 errMsg.textContent='正在测试连接…';
 const res=await chrome.runtime.sendMessage({
  type:'save_config',
  config:{port:Number(portInput.value),token:tokenInput.value}
 });
 if(res?.status)renderStatus(res.status);
 if(res&&!res.ok&&res.error)errMsg.textContent=res.error;
});

pingBtn.addEventListener('click',async()=>{
 errMsg.textContent='正在发送心跳…';
 const res=await chrome.runtime.sendMessage({type:'ping_now'});
 if(res?.status)renderStatus(res.status);
});
