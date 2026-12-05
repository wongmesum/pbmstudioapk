import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';

// Repository callbacks must resolve job IDs to private, validated files and
// create the output atomically. Capabilities are never accepted in a URL.
export function createTransferHttp({capabilities,openRead,openWrite,maxOutputBytes=250*1024*1024}) {
  if(!capabilities||typeof openRead!=='function'||typeof openWrite!=='function'||!Number.isSafeInteger(maxOutputBytes)||maxOutputBytes<1)throw Error('Transfer tidak dikonfigurasi.');
  return async function transfer(req,res){
    const reject=(status,message)=>{if(!res.headersSent){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','referrer-policy':'no-referrer'});res.end(JSON.stringify({message}))}else res.destroy()};
    if(req.method!=='GET'&&req.method!=='PUT')return reject(405,'Metode tidak didukung.');
    const match=String(req.headers.authorization||'').match(/^Bearer ([A-Za-z0-9_-]{43})$/);
    if(!match)return reject(403,'Izin transfer tidak valid.');
    const operation=req.method==='GET'?'read':'write';let grant;
    try{grant=capabilities.consume(match[1],operation)}catch{return reject(403,'Izin transfer tidak valid.')}
    try{
      if(operation==='read'){
        const item=await openRead(grant);
        if(!item?.stream||!Number.isSafeInteger(item.size)||item.size<1)throw Error('Missing media');
        res.writeHead(200,{'content-type':'application/octet-stream','content-length':item.size,'cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff'});
        await pipeline(item.stream,res);return;
      }
      const declared=req.headers['content-length'];
      if(declared!==undefined&&(!/^\d+$/.test(String(declared))||Number(declared)>maxOutputBytes))return reject(413,'Hasil render terlalu besar.');
      if(grant.assetId!=='result')return reject(403,'Izin transfer tidak valid.');
      const item=await openWrite(grant);
      if(!item?.stream||typeof item.commit!=='function'||typeof item.abort!=='function')throw Error('Output unavailable');
      let bytes=0;
      const limit=new Transform({transform(chunk,_encoding,callback){bytes+=chunk.length;callback(bytes>maxOutputBytes?Error('Output too large'):null,chunk)}});
      try{await pipeline(req,limit,item.stream);if(!bytes)throw Error('Empty output');await item.commit(bytes)}catch(error){await item.abort().catch(()=>{});throw error}
      res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end('{"ok":true}');
    }catch{return reject(500,'Transfer gagal.')}
  };
}
