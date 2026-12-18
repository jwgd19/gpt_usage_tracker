import {DatabaseSync} from 'node:sqlite';
import {zstdDecompressSync} from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export const day=86400000;
export function open(file){
 const db=new DatabaseSync(file);
 db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS samples(at INTEGER,source TEXT,plan TEXT,minutes INTEGER,used REAL,reset INTEGER,PRIMARY KEY(at,source,minutes));
 CREATE TABLE IF NOT EXISTS usage(at INTEGER,session TEXT,position INTEGER,model TEXT,effort TEXT,speed TEXT,version TEXT,context_limit INTEGER,input INTEGER,cached INTEGER,output INTEGER,reasoning INTEGER,cache_write INTEGER,quality TEXT,PRIMARY KEY(session,position));
 CREATE INDEX IF NOT EXISTS usage_time ON usage(at);
 CREATE TABLE IF NOT EXISTS cursors(session TEXT PRIMARY KEY,offset INTEGER,state TEXT,mtime REAL);
 CREATE TABLE IF NOT EXISTS health(at INTEGER,kind TEXT);
 CREATE TABLE IF NOT EXISTS control(id INTEGER PRIMARY KEY,pid INTEGER,beat INTEGER,stop INTEGER,next INTEGER);
 CREATE VIEW IF NOT EXISTS costs AS SELECT *,input>272000 AS long_context,
 CASE WHEN model IN ('gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol') AND cached IS NOT NULL AND coalesce(cache_write,0)=0 AND quality!='aggregate' THEN
 round(((8*(input-cached)+0.4*cached)*(CASE WHEN input>272000 THEN 2 ELSE 1 END)
 +output*(CASE WHEN input>272000 THEN 60 ELSE 40 END))*(CASE WHEN model='gpt-6.2-sol' THEN 0.25 ELSE 1 END)/1000000.0,8) END AS standard_usd,
 CASE WHEN model IN ('gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol') THEN 'standard-2026-12-17' END AS price_version,
 round(100.0*cached/nullif(input,0),3) AS cache_pct,round(100.0*reasoning/nullif(output,0),3) AS reasoning_pct FROM usage;`);
 return db;
}
export function transaction(db,fn){
 db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}
}
export function sample(db,source,{at,plan,windows}){
 const insert=db.prepare('INSERT OR IGNORE INTO samples VALUES(?,?,?,?,?,?)');
 for(const [min,pct,reset] of windows){
  if(Number.isFinite(at)&&Number.isInteger(min)&&min>0&&Number.isFinite(pct)&&pct>=0&&pct<=100)
   insert.run(at,source,plan??null,min,pct,Number.isFinite(reset)?reset:null);
 }
}
export function classify(prev,s){
 if(!prev)return 'first';
 if(prev.plan!==s.plan)return 'plan_change';
 if(!prev.reset||!s.reset)return 'unknown_reset';
 if(Math.abs(prev.reset-s.reset)>5)return s.at<prev.reset*1000-5000?'early_change':'new_window';
 if(prev.at>=s.at || s.at>=s.reset*1000)return 'uncertain';
 if(s.used<prev.used)return 'recovery';
 if(s.at-prev.at>35*60000)return 'gap';
 return 'same_window';
}
function safe(x){return typeof x==='string'&&/^[a-z0-9._:+-]{1,80}$/i.test(x)?x:null}
function processLine(db,row,s,id,pos,cut){
 const {payload:p,type}=row;
 if(!p)return;
 if(type==='session_meta')s.version=safe(p.cli_version);
 if(type==='turn_context'){
  s.model=safe(p.model);s.effort=safe(p.effort);s.speed=safe(p.service_tier);return;
 }
 if(type!=='event_msg'||p.type!=='token_count')return;
 const at=Date.parse(row.timestamp), r=p.rate_limits;
 if(!Number.isFinite(at))return;
 if(at>=cut && r && (!r.limit_id||r.limit_id==='codex')){
  sample(db,'log:'+id,{at,plan:safe(r.plan_type),windows:[r.primary,r.secondary].filter(Boolean).map(w=>[w.window_minutes,w.used_percent,w.resets_at])});
 }
 const u=p.info?.total_token_usage;
 if(!u)return;
 const a=[u.input_tokens,u.cached_input_tokens,u.output_tokens,u.reasoning_output_tokens,u.cache_write_input_tokens].map(n=>Number.isSafeInteger(n)&&n>=0?n:null);
 if(a[0]===null||a[2]===null)return;
 const old=s.a;s.a=a;
 if(at<cut)return;
 const reset=old && (a[0]<old[0]||a[2]<old[2]);
 if(reset){db.prepare("INSERT INTO health VALUES(?,'counter_reset')").run(at);return}
 const d=a.map((x,i)=>x===null?null:old?(old[i]===null?null:x-old[i]):x);
 if(!d[0]&&!d[2])return;
 if(d[1]>d[0]||d[3]>d[2]||d.some(n=>n<0)){db.prepare("INSERT INTO health VALUES(?,'invalid_delta')").run(at);return}
 db.prepare('INSERT OR REPLACE INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(at,id,pos,s.model??null,s.effort??null,s.speed??null,s.version??null,p.info.model_context_window??null,...d,p.info.last_token_usage && (p.info.last_token_usage.input_tokens!==d[0]||p.info.last_token_usage.output_tokens!==d[2])?'aggregate':old?'delta':'initial');
}
export function scan(db,root,cut=Date.now()-30*day){
 let changed=0,errors=0;
 function walk(dir){
  for(const e of fs.readdirSync(dir,{withFileTypes:true})){
   if(e.isSymbolicLink())continue;
   const file=path.join(dir,e.name);
   if(e.isDirectory()){walk(file);continue}
   const zipped=e.name.endsWith('.jsonl.zst');
   if(!e.isFile()||(!zipped&&!e.name.endsWith('.jsonl')))continue;
   try{
    const st=fs.statSync(file);if(st.mtimeMs<cut)continue;
    const id=createHash('sha256').update(e.name.replace(/\.zst$/,'')).digest('hex').slice(0,24);
    const cur=db.prepare('SELECT * FROM cursors WHERE session=?').get(id);
    if(cur?.mtime===st.mtimeMs&&(zipped||cur.offset===st.size))continue;
    const raw=zipped?zstdDecompressSync(fs.readFileSync(file),{maxOutputLength:512*1024*1024}):null;
    const size=raw?.length??st.size;
    const restart= !cur||cur.offset>size||(cur.offset===size&&st.mtimeMs!==cur.mtime);
    let pos=restart?0:cur.offset,s=restart?{}:JSON.parse(cur.state);
    const fd=fs.openSync(file,'r');
    try{
     transaction(db,()=>{
      let offset=pos,tail=Buffer.alloc(0);
      while(offset<size){
       const buf=Buffer.allocUnsafe(Math.min(262144,size-offset));
       const n=raw?raw.copy(buf,0,offset,offset+buf.length):fs.readSync(fd,buf,0,buf.length,offset);if(!n)break;
       offset+=n;
       const block=Buffer.concat([tail,buf.subarray(0,n)]);
       let start=0,end;
       while((end=block.indexOf(10,start))!==-1){
        const line=block.subarray(start,end);
        const atPos=pos;pos+=end-start+1;start=end+1;
        if(!line.includes('"token_count"')&&!line.includes('"turn_context"')&&!line.includes('"session_meta"'))continue;
        let row;try{row=JSON.parse(line.toString())}catch{errors++;continue}
        processLine(db,row,s,id,atPos,cut);
       }
       tail=block.subarray(start);
      }
      db.prepare('INSERT OR REPLACE INTO cursors VALUES(?,?,?,?)').run(id,pos,JSON.stringify(s),st.mtimeMs);
     });
     changed++;
    }finally{fs.closeSync(fd)}
   }catch{errors++}
  }
 }
 walk(root);
 return {changed,errors};
}
export function exportData(db,dir){
 fs.mkdirSync(dir,{recursive:true});
 function save(name,fields,rows){
  const encode=x=>x==null?'':'"'+String(x).replaceAll('"','""')+'"';
  const data=[fields.join(','),...rows.map(r=>fields.map(k=>encode(r[k])).join(','))];
  fs.writeFileSync(path.join(dir,name+'.csv'),'\uFEFF'+data.join('\r\n')+'\r\n');
 }
 for(const table of ['costs','health']){
  const q=db.prepare("select datetime(at/1000.0,'unixepoch') as utc,* from "+table+" order by at");
  save(table,q.columns().map(c=>c.name),q.all());
 }
 const last=new Map();
 const rows=db.prepare('select * from samples order by at,source,minutes').all().map(s=>{
  const key=s.minutes,prev=last.get(key),quality=classify(prev,s);last.set(key,s);
  return {...s,utc:new Date(s.at).toISOString(),reset_utc:s.reset?new Date(s.reset*1000).toISOString():null,left:100-s.used,quality,delta_pp:quality==='same_window'?s.used-prev.used:null};
 });
 save('windows',['utc','source','plan','minutes','used','left','reset_utc','quality','delta_pp'],rows);
}
