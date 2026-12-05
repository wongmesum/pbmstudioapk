import http from 'node:http';
import {downloadChatFile} from './file-input.mjs';
const maxBytes=12*1024*1024;
export function createAudioHandlers({socketPath,readJson,json,download=downloadChatFile,request=http.request}){
  return {'/api/mcp/audio-process':async(req,res)=>{
    const input=await readJson(req),file=input.file;if(!file||typeof file.download_url!=='string')return json(res,400,{message:'Lampirkan audio MP3 atau WAV dari ChatGPT.'});
    const {awal,akhir,volume,fade_masuk,fade_keluar}=input,kecepatan=input.kecepatan??1,bass=input.bass??0,treble=input.treble??0,kompresi=input.kompresi??0,gema=input.gema??0,values=[awal,akhir,volume,fade_masuk,fade_keluar,kecepatan,bass,treble,kompresi,gema];if(!values.every(n=>typeof n==='number'&&Number.isFinite(n))||awal<0||awal>3600||akhir<=awal||akhir>3720||akhir-awal>120||kecepatan<0.5||kecepatan>2||(akhir-awal)/kecepatan>120||bass< -12||bass>12||treble< -12||treble>12||kompresi<0||kompresi>1||gema<0||gema>1||volume<0||volume>2||fade_masuk<0||fade_keluar<0||fade_masuk>30||fade_keluar>30||fade_masuk>(akhir-awal)/kecepatan||fade_keluar>(akhir-awal)/kecepatan)return json(res,400,{message:'Pengaturan audio tidak valid.'});
    let bytes;try{bytes=await download(file.download_url)}catch{return json(res,400,{message:'File audio tidak dapat diunduh. Pastikan file masih tersedia dan maksimal 12 MB.'})}
    try{
      const params=new URLSearchParams({awal:String(awal),akhir:String(akhir),volume:String(volume),fade_masuk:String(fade_masuk),fade_keluar:String(fade_keluar),kecepatan:String(kecepatan),bass:String(bass),treble:String(treble),kompresi:String(kompresi),gema:String(gema)});
      const result=await new Promise((resolve,reject)=>{const outgoing=request({socketPath,path:'/process?'+params,method:'POST',headers:{'content-type':'application/octet-stream','content-length':bytes.length},timeout:60000},response=>{const chunks=[];let length=0;response.on('data',chunk=>{length+=chunk.length;if(length>maxBytes)response.destroy(Error('large'));else chunks.push(chunk)});response.on('end',()=>resolve({status:response.statusCode,type:response.headers['content-type']||'',bytes:Buffer.concat(chunks)}));response.on('error',reject)});outgoing.on('timeout',()=>outgoing.destroy(Error('timeout')));outgoing.on('error',reject);outgoing.end(bytes)});
      if(result.status!==200||!result.type.startsWith('audio/mpeg'))return json(res,result.status===429?429:422,{message:result.status===429?'Pengolah audio sedang sibuk. Coba lagi.':'Audio tidak dapat diproses. Periksa format dan durasi.'});
      res.writeHead(200,{'content-type':'audio/mpeg','content-length':result.bytes.length});res.end(result.bytes);
    }catch{return json(res,503,{message:'Pengolah audio belum tersedia. Coba lagi.'})}
  }};
}
