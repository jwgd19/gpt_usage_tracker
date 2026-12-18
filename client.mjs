import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {locate} from './rpc.mjs';

export class Client {
  seq=0;
  async read(){
    if(!this.child){
      const c=this.child=spawn(locate(),['app-server','--stdio'],{windowsHide:true,stdio:['pipe','pipe','ignore']});
      const broken=()=>{if(this.child===c)this.close()};
      c.on('error',broken); c.on('exit',broken); c.stdin.on('error',broken);
      createInterface({input:c.stdout}).on('line',line=>{
        if(c!==this.child || !this.pending)return;
        let m;try{m=JSON.parse(line)}catch{return}
        if(m.id!==this.pending.id)return;
        const {resolve,reject}=this.pending; this.pending=null;
        if(!m.error)return resolve(m.result);
        const msg=m.error.message??'';
        const e=new Error(/429|too many requests/i.test(msg)?'rate_limit':/401|sign.?in|login|unauthorized|not authenticated/i.test(msg)?'login':'rpc_error');
        e.wait=Number(m.error.data?.retryAfterSeconds)||Number(msg.match(/retry.after\D{0,5}(\d+)/i)?.[1])||0;
        reject(e);
      });
      await this.call('initialize',{clientInfo:{name:'gpttracker',title:'GPTtracker',version:'1.0.0'}});
      c.stdin.write('{"method":"initialized","params":{}}\n');
    }
    const r=await this.call('account/rateLimits/read',{});
    const b=r?.rateLimitsByLimitId?.codex??r?.rateLimits;
    if(!b || (b.limitId && b.limitId!=='codex'))throw Error('no_bucket');
    const windows=[b.primary,b.secondary].filter(w=>Number.isFinite(w?.usedPercent)&&w.windowDurationMins>0)
      .map(w=>[w.windowDurationMins,w.usedPercent,w.resetsAt??null]);
    if(!windows.length)throw Error('empty');
    return {at:Date.now(),plan:b.planType??null,windows};
  }
  call(method,params){
    const id=++this.seq;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>this.close(),25000);
      this.pending={id,resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}};
      this.child.stdin.write(JSON.stringify({id,method,params})+'\n');
    });
  }
  close(){
    this.pending?.reject(Error('disconnected'));this.pending=null;
    const c=this.child;this.child=null;
    if(c){c.stdin.end();setTimeout(()=>{if(c.exitCode===null)c.kill()},2000).unref()}
  }
}
