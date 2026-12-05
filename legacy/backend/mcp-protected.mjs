// Staging bridge: runs in the backend process and never forwards license secrets.
import {Readable} from 'node:stream';
import {protectedTools,validate} from './protected-tools.mjs';

export function createMcpProtected({grantStore,handlers,resourceMetadataUrl,publishAudio,publishFile}) {
  const descriptions=protectedTools.map(tool=>({...tool,securitySchemes:[{type:'oauth2',scopes:['studio:use']}]}));
  const reply=(res,status,body,headers={})=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store',...headers});res.end(JSON.stringify(body))};
  return async function handle(req,res){
    if(req.method!=='POST'){reply(res,405,{error:'method_not_allowed'},{allow:'POST'});return}
    const match=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization||''),subject=match&&grantStore.authenticate(match[1]);
    if(!subject){reply(res,401,{error:'unauthorized'},{'www-authenticate':`Bearer resource_metadata="${resourceMetadataUrl}", scope="studio:use"`});return}
    let raw='';try{for await(const chunk of req){raw+=chunk;if(raw.length>1024*1024)throw Error()}}catch{reply(res,413,{error:'too_large'});return}
    let message;try{message=JSON.parse(raw);if(message.jsonrpc!=='2.0'||typeof message.method!=='string'||Array.isArray(message))throw Error()}catch{reply(res,400,{jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}});return}
    if(message.id===undefined){res.writeHead(202,{'cache-control':'no-store'});res.end();return}
    let result;
    if(message.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'studio-bangalimin',version:'0.1.0'}};
    else if(message.method==='tools/list')result={tools:descriptions};
    else if(message.method==='ping')result={};
    else if(message.method==='tools/call'){
      try{
        const name=message.params?.name,args=message.params?.arguments??{},[endpoint,payload]=validate(name,args),handler=handlers[endpoint];
        if(typeof handler!=='function')throw Error('Fitur belum tersedia');
        const input=Readable.from(payload===null?[]:[Buffer.from(JSON.stringify(payload))]);input.access={ok:true,status:'license',licenseId:subject.licenseId,body:{deviceId:subject.deviceId,deviceLock:subject.deviceLock,hardwareId:subject.hardwareId||undefined}};input.headers={'content-type':'application/json'};
        let status=200,chunks=[],headers={};const output={writeHead(code,values={}){status=code;headers=values;return this},end(chunk){if(chunk)chunks.push(Buffer.from(chunk))}};
        await handler(input,output);const bytes=Buffer.concat(chunks);if(bytes.length>(['edit_metadata','ganti_sampul','olah_audio','gabung_audio','campur_audio'].includes(name)?12:8)*1024*1024)throw Error('Hasil terlalu besar');
        if(status<200||status>=300){let value;try{value=JSON.parse(bytes.toString('utf8'))}catch{}throw Error(value?.message||`Layanan gagal (HTTP ${status})`)}
        if(name==='buat_suara'){if(!String(headers['content-type']||'').startsWith('audio/wav')||bytes.length<44||bytes.toString('ascii',0,4)!=='RIFF')throw Error('Audio suara tidak valid');if(typeof publishAudio!=='function')throw Error('Audio sementara tidak tersedia');result={content:[{type:'text',text:JSON.stringify(publishAudio(bytes))}]}}
        else if(['edit_metadata','ganti_sampul','olah_audio','gabung_audio','campur_audio'].includes(name)){if(!String(headers['content-type']||'').startsWith('audio/mpeg')||bytes.length<44||!(bytes.toString('ascii',0,3)==='ID3'||(bytes[0]===255&&(bytes[1]&224)===224))||typeof publishFile!=='function')throw Error('File MP3 hasil edit tidak valid');result={content:[{type:'text',text:JSON.stringify(publishFile(bytes,{mimeType:'audio/mpeg',filename:'studio-bangalimin.mp3'}))}]}}
        else if(name==='lihat_sampul'){const type=String(headers['content-type']||'');if(!['image/png','image/jpeg'].includes(type)||bytes.length<32||bytes.length>2*1024*1024)throw Error('Sampul tidak valid');result={content:[{type:'image',data:bytes.toString('base64'),mimeType:type}]}}
        else{const value=JSON.parse(bytes.toString('utf8'));result={content:[{type:'text',text:JSON.stringify(value)}]}}
      }catch(error){result={isError:true,content:[{type:'text',text:String(error?.message||'Fitur gagal dijalankan').slice(0,300)}]}}
    }else{reply(res,200,{jsonrpc:'2.0',id:message.id,error:{code:-32601,message:'Method not found'}});return}
    reply(res,200,{jsonrpc:'2.0',id:message.id,result});
  };
}
