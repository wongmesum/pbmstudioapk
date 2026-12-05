import crypto from 'node:crypto';

// Short-lived, capability-based downloads; no file names or transcript in URL.
export function createVoiceOutput({origin,clock=()=>Date.now()}){
  const files=new Map(),ttl=15*60*1000,maxBytes=32*1024*1024,maxItems=40;let size=0;
  function discard(token){const item=files.get(token);if(item){size-=item.bytes.length;files.delete(token)}}
  function cleanup(){for(const [token,item] of files)if(item.expires<=clock())discard(token)}
  function publishFile(bytes,{mimeType='audio/wav',filename='studio-bangalimin.wav'}={}){
    cleanup();if(!Buffer.isBuffer(bytes)||bytes.length<44||bytes.length>12*1024*1024||!['audio/wav','audio/mpeg'].includes(mimeType)||!/^studio-bangalimin\.(?:wav|mp3)$/.test(filename))throw Error('Ukuran atau format file tidak didukung');
    while(files.size>=maxItems||size+bytes.length>maxBytes){const oldest=files.keys().next().value;if(!oldest)throw Error('Penyimpanan audio sedang penuh');discard(oldest)}
    const token=crypto.randomBytes(32).toString('hex'),expires=clock()+ttl;files.set(token,{bytes,expires,mimeType,filename});size+=bytes.length;
    return {audio_url:`${origin}/bangalimin/api/public/mcp-voice?token=${token}`,format:mimeType==='audio/mpeg'?'mp3':'wav',berlaku_sampai:new Date(expires).toISOString(),catatan:'Tautan sementara; siapa pun yang memilikinya dapat membuka audio sampai masa berlakunya habis.'};
  }
  function publish(bytes){return publishFile(bytes)}
  function handle(req,res,url){
    cleanup();const token=url.searchParams.get('token')||'';const item=/^[a-f0-9]{64}$/.test(token)?files.get(token):null;
    if(!item){res.writeHead(404,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify({message:'Audio sudah kedaluwarsa atau tidak ditemukan.'}));return}
    res.writeHead(200,{'content-type':item.mimeType,'content-length':item.bytes.length,'cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff','content-disposition':`inline; filename="${item.filename}"`});res.end(req.method==='HEAD'?undefined:item.bytes);
  }
  return {publish,publishFile,handle};
}
