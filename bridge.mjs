import {recordHistory} from './official.mjs';
import {HISTORY_LIMIT} from './extension/history-schema.mjs';
import http from 'node:http';
import fs from 'node:fs';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {recordWebEvent,transaction} from './store.mjs';

export const DEFAULT_WEB_PORT=47821;
export const TOKEN_FILE='web-bridge.token';
const MAX_BODY_BYTES=8192;
const MAX_BATCH=20;
const TOKEN_RE=/^[a-f0-9]{64}$/;
const EXT_ORIGIN_RE=/^chrome-extension:\/\/[a-z0-9]{16,64}$/i;

export function parseWebPort(raw=process.env.TRACKER_WEB_PORT){
 if(raw==null||String(raw).trim()==='')return DEFAULT_WEB_PORT;
 const text=String(raw).trim();
 if(text.toLowerCase()==='off')return null;
 if(!/^\d+$/.test(text))throw Error('TRACKER_WEB_PORT must be 1-65535 or off');
 const port=Number(text);
 if(port<1||port>65535)throw Error('TRACKER_WEB_PORT must be 1-65535 or off');
 return port;
}

export function ensureToken(file=TOKEN_FILE,{rotate=false}={}){
 if(!rotate&&fs.existsSync(file)){
  const existing=fs.readFileSync(file,'utf8').trim();
  if(TOKEN_RE.test(existing))return existing;
 }
 const token=randomBytes(32).toString('hex');
 fs.writeFileSync(file,token+'\n',{mode:0o600});
 return token;
}

function authorized(header,expected){
 if(typeof header!=='string'||!header.startsWith('Bearer '))return false;
 const actual=Buffer.from(header.slice(7),'utf8');
 const target=Buffer.from(expected,'utf8');
 return actual.length===target.length&&timingSafeEqual(actual,target);
}

export function createBridge({db,token,port=DEFAULT_WEB_PORT,now=()=>Date.now()}){
 if(typeof token!=='string'||!TOKEN_RE.test(token))throw Error('Invalid bridge token');
 const server=http.createServer((req,res)=>{
  const origin=req.headers.origin;
  let cors={};
  const send=(code,body,extra={})=>{
   if(res.writableEnded)return;
   const payload=body===null?'':JSON.stringify(body);
   res.writeHead(code,{
    ...(payload?{'Content-Type':'application/json; charset=utf-8'}:{}),
    'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',
    ...cors,
    ...extra
   });
   res.end(payload);
  };
  if(origin!==undefined){
   if(!EXT_ORIGIN_RE.test(origin))return send(403,{error:'forbidden_origin'});
   cors={
    'Access-Control-Allow-Origin':origin,
    'Access-Control-Allow-Headers':'Authorization, Content-Type',
    'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
    'Vary':'Origin'
   };
  }
  if(req.method==='OPTIONS'){
   if(origin===undefined)return send(403,{error:'forbidden_origin'});
   return send(204,null);
  }
  const rawUrl=req.url||'/';
  if(rawUrl.includes('?'))return send(400,{error:'query_not_allowed'});
  if(!authorized(req.headers.authorization,token))return send(401,{error:'unauthorized'});
  if(rawUrl==='/v1/health'){
   if(req.method!=='GET')return send(405,{error:'method_not_allowed'});
   return send(200,{ok:true,service:'gpttracker',version:'0.2.0',now:Math.floor(now())});
  }
  const history=rawUrl==='/v1/official-history';
  if(history||rawUrl==='/v1/events'){
   if(history&&!origin)return send(403,{error:'forbidden_origin'});
   if(req.method!=='POST')return send(405,{error:'method_not_allowed'});
   const ct=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase();
   if(ct!=='application/json')return send(415,{error:'unsupported_media_type'});
   const chunks=[];
   let size=0,tooLarge=false;
   req.on('data',chunk=>{
    if(tooLarge)return;
    size+=chunk.length;
    if(size>(history?HISTORY_LIMIT:MAX_BODY_BYTES)){
     tooLarge=true;
     send(413,{error:'payload_too_large'},{Connection:'close'});
     req.resume();
     return;
    }
    chunks.push(chunk);
   });
   req.on('end',()=>{
    if(tooLarge||res.writableEnded)return;
    let parsed;
    try{parsed=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return send(400,{error:'invalid_json'})}
    let items;
    if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)&&Object.keys(parsed).length===1&&Array.isArray(parsed.events)){
     if(!parsed.events.length||parsed.events.length>MAX_BATCH)return send(400,{error:'invalid_batch_size'});
     items=parsed.events;
    }else{
     items=[parsed];
    }
    try{
     const summary=transaction(db,()=>{
      if(history)return recordHistory(db,parsed,now());
      let accepted=0,duplicates=0;
      const at=now();
      for(const item of items){
       const r=recordWebEvent(db,item,at);
       if(r.accepted)accepted++;
       else if(r.duplicate)duplicates++;
      }
      return {accepted,duplicates};
     });
     return send(200,{ok:true,...summary});
    }catch(e){
     if(e?.isValidation)return send(400,{error:e.code});
     if(e?.code==='ERR_SQLITE_ERROR'&&(e.errcode===5||e.errcode===6||/locked|busy/i.test(String(e.message))))
      return send(503,{error:'database_busy'});
     return send(500,{error:'internal_error'});
    }
   });
   req.on('error',()=>{if(!res.writableEnded)res.destroy()});
   return;
  }
  return send(404,{error:'not_found'});
 });
 server.requestTimeout=10000;
 server.headersTimeout=5000;
 return {
  start(){
   return new Promise((resolve,reject)=>{
    const onError=e=>{server.off('listening',onListening);reject(e)};
    const onListening=()=>{
     server.off('error',onError);
     const addr=server.address();
     resolve({host:'127.0.0.1',port:addr.port});
    };
    server.once('error',onError);
    server.once('listening',onListening);
    server.listen(port,'127.0.0.1');
   });
  },
  close(){
   return new Promise(resolve=>{
    if(!server.listening)return resolve();
    server.closeAllConnections?.();
    server.close(()=>resolve());
   });
  },
  address(){return server.listening?server.address():null}
 };
}
