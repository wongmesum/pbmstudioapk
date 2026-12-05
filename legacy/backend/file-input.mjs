import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';

const maxBytes=12*1024*1024;
export function allowedFileURL(input){
  let url;try{url=new URL(input)}catch{throw Error('Alamat file tidak valid')}
  const host=url.hostname.toLowerCase(),allowed=host==='openai.com'||host.endsWith('.openai.com')||host==='oaiusercontent.com'||host.endsWith('.oaiusercontent.com')||host.endsWith('.blob.core.windows.net');
  if(url.protocol!=='https:'||!allowed||url.username||url.password||url.port||url.hash||String(input).length>8192)throw Error('Sumber file tidak didukung');return url;
}
export function publicIPv4(ip){
  if(net.isIP(ip)!==4)return false;const [a,b,c]=ip.split('.').map(Number);
  return !(a===0||a===10||a===127||a>=224||(a===100&&b>=64&&b<=127)||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===192&&b===0)||(a===192&&b===88&&c===99)||(a===198&&(b===18||b===19))||(a===198&&b===51&&c===100)||(a===203&&b===0&&c===113));
}
export async function downloadChatFile(input,{resolve=dns.lookup,get=https.get}={}){
  let url=allowedFileURL(input);
  for(let redirects=0;redirects<=2;redirects++){
    let addresses;try{addresses=await resolve(url.hostname,{all:true,family:4,verbatim:true})}catch{throw Error('Sumber file tidak dapat dihubungi')}
    if(!addresses.length||addresses.some(x=>!publicIPv4(x.address)))throw Error('Sumber file tidak aman');
    const current=url,result=await new Promise((resolveResult,reject)=>{
      const request=get(current,{family:4,lookup:(_hostname,_options,cb)=>cb(null,addresses[0].address,4),timeout:20000,headers:{accept:'audio/mpeg, application/octet-stream'}},response=>{
        if([301,302,303,307,308].includes(response.statusCode)){const location=response.headers.location;response.resume();if(!location){reject(Error('Pengalihan file tidak valid'));return}resolveResult({redirect:location});return}
        if(response.statusCode!==200){response.resume();reject(Error('File tidak tersedia'));return}
        const claimed=Number(response.headers['content-length']||0);if(claimed>maxBytes){response.destroy();reject(Error('File melebihi 12 MB'));return}
        const parts=[];let size=0;response.on('data',chunk=>{size+=chunk.length;if(size>maxBytes){response.destroy(Error('File melebihi 12 MB'));return}parts.push(chunk)});response.on('error',reject);response.on('end',()=>resolveResult({bytes:Buffer.concat(parts)}));
      });request.on('timeout',()=>request.destroy(Error('Waktu unduh file habis')));request.on('error',reject);
    });
    if(result.bytes)return result.bytes;
    try{url=allowedFileURL(new URL(result.redirect,current).href)}catch{throw Error('Pengalihan file tidak aman')}
  }
  throw Error('Terlalu banyak pengalihan file');
}
