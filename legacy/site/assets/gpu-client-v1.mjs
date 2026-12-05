import {prepareUserUpload} from './gpu-project-packager-v1.mjs';
import {loopRenderPlan} from './gpu-loop-render-plan-v1.mjs';
const BASE='/bangalimin/api/gpu';
const validId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function createGpuClient({getHeaders,getBlob=()=>null,fetchImpl=fetch,origin=globalThis.location?.origin}){
  if(typeof getHeaders!=='function'||typeof fetchImpl!=='function'||!origin)throw Error('Sambungan GPU belum siap.');
  async function request(url,options={}){
    const headers={...await getHeaders(),...(options.headers||{})};
    const response=await fetchImpl(url,{...options,headers,credentials:'same-origin',cache:'no-store'});
    if(!response.ok){let value;try{value=await response.json()}catch{}throw Error(value?.message||'Sambungan GPU belum tersedia.')}
    return response;
  }
  async function json(url,options){return (await request(url,options)).json()}
  return {
    async startLoop({visual,audio=null,duration,width,height,fps=30,signal,onProgress=()=>{}}){
      if(!(visual instanceof Blob)||(audio!==null&&!(audio instanceof Blob)))throw Error('Pilih gambar atau video untuk loop.');
      const extOf=(file,types)=>{const ext=String(file.name||'').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];if(!types.includes(ext))throw Error('Format berkas loop belum didukung GPU.');return ext};
      const visualExt=extOf(visual,['png','jpg','jpeg','webp','mp4','mov','webm','mkv']);
      const audioExt=audio?extOf(audio,['mp3','wav','m4a','aac','ogg','opus','flac','webm']):null;
      const image=['png','jpg','jpeg','webp'].includes(visualExt);
      loopRenderPlan({visual:`${image?'image':'video'}-1.${visualExt}`,audio:audio?`audio-2.${audioExt}`:null,duration,width,height,fps});
      const inputs=[{id:'asset-1',ext:visualExt,blob:visual},...(audio?[{id:'asset-2',ext:audioExt,blob:audio}]:[])];
      if(inputs.reduce((n,x)=>n+x.blob.size,0)>100*1024*1024)throw Error('Total berkas melebihi batas 100 MB.');
      onProgress('Memeriksa berkas…');
      const assets=[];for(const item of inputs){if(!item.blob.size)throw Error('Berkas loop kosong.');const digest=await crypto.subtle.digest('SHA-256',await item.blob.arrayBuffer());assets.push({id:item.id,ext:item.ext,size:item.blob.size,sha256:Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')})}
      onProgress('Menyiapkan loop GPU…');
      const project=await json(`${BASE}/projects`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({kind:'loop',visualId:'asset-1',audioId:audio?'asset-2':null,duration,width,height,fps,assets}),signal});
      if(!validId.test(project?.id||''))throw Error('Proyek GPU tidak valid.');
      for(const [i,file] of inputs.entries()){onProgress(`Mengunggah berkas ${i+1}/${inputs.length}…`);await request(`${BASE}/projects/${project.id}/assets/${file.id}`,{method:'PUT',headers:{'content-type':'application/octet-stream'},body:file.blob,signal})}
      onProgress('Memulai antrean GPU…');return json(`${BASE}/jobs`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({projectId:project.id}),signal});
    },
    async start({scene,mainAudio,duration,fps,signal,onProgress=()=>{}}){
      onProgress('Memeriksa proyek…');
      const prepared=await prepareUserUpload({scene,mainAudio,duration,fps,resolveMedia:async src=>{
        const existing=getBlob(src);if(existing instanceof Blob)return existing;
        let url;try{url=new URL(src,origin)}catch{throw Error('Berkas proyek tidak dapat dibaca.')}
        if(url.origin!==origin||!['blob:','https:','http:'].includes(url.protocol))throw Error('Berkas proyek berada di sumber yang belum didukung.');
        const response=await fetchImpl(url.href,{signal});if(!response.ok)throw Error('Berkas proyek tidak dapat dibaca.');return response.blob();
      }});
      onProgress('Menyiapkan proyek GPU…');
      const project=await json(`${BASE}/projects`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(prepared.manifest),signal});
      if(!validId.test(project?.id||''))throw Error('Proyek GPU tidak valid.');
      for(const [i,file] of prepared.files.entries()){
        onProgress(`Mengunggah berkas ${i+1}/${prepared.files.length}…`);
        await request(`${BASE}/projects/${project.id}/assets/${file.id}`,{method:'PUT',headers:{'content-type':'application/octet-stream'},body:file.blob,signal});
      }
      onProgress('Memulai antrean GPU…');
      const job=await json(`${BASE}/jobs`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({projectId:project.id}),signal});
      if(!validId.test(job?.id||''))throw Error('Pekerjaan GPU tidak valid.');return job;
    },
    async latest(signal){return (await json(`${BASE}/jobs/latest`,{signal})).job},
    async status(id,signal){if(!validId.test(id||''))throw Error('Pekerjaan GPU tidak valid.');return json(`${BASE}/jobs/${id}`,{signal})},
    async result(id,signal){if(!validId.test(id||''))throw Error('Pekerjaan GPU tidak valid.');return (await request(`${BASE}/jobs/${id}/result`,{signal})).blob()}
  };
}
