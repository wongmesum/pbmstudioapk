import {Readable} from 'node:stream';
export function createSpeechHandlers({audioHandlers,providerSpeech,readJson,json}){
  return {'/api/mcp/audio-transcribe':async(req,res)=>{
    const {file,provider,language}=await readJson(req);
    if(!file||!['groq','deepgram'].includes(provider)||(language&&!/^[a-z]{2}$/.test(language)))return json(res,400,{message:'Pengaturan transkripsi tidak valid.'});
    const processing=Readable.from([Buffer.from(JSON.stringify({file,awal:0,akhir:120,volume:1,fade_masuk:0,fade_keluar:0}))]);let status=200,parts=[];const response={writeHead(code){status=code},end(bytes){if(bytes)parts.push(Buffer.from(bytes))}};
    await audioHandlers['/api/mcp/audio-process'](processing,response);const audio=Buffer.concat(parts);if(status!==200){let error;try{error=JSON.parse(audio.toString())}catch{}return json(res,status,{message:error?.message||'Audio tidak dapat diproses.'})}
    if(audio.length>8*1024*1024)return json(res,413,{message:'Audio hasil pemrosesan terlalu besar.'});
    const upstream=Readable.from([audio]);upstream.headers={'content-type':'audio/mpeg'};upstream.access=req.access;
    let providerStatus=200,providerParts=[];const providerResponse={writeHead(code){providerStatus=code},end(bytes){if(bytes)providerParts.push(Buffer.from(bytes))}};
    await providerSpeech(upstream,providerResponse,new URL('http://localhost/?'+new URLSearchParams({provider,language})));
    let result;try{result=JSON.parse(Buffer.concat(providerParts).toString('utf8'))}catch{return json(res,502,{message:'Hasil transkripsi tidak valid.'})}
    if(providerStatus!==200)return json(res,providerStatus,{message:result.message||'Penyedia transkripsi tidak tersedia.'});
    if(!Array.isArray(result.segments))return json(res,502,{message:'Hasil transkripsi tidak valid.'});
    return json(res,200,{provider,batas_detik:120,segments:result.segments});
  }};
}
