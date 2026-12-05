import {convertSimpleAudioProject} from './gpu-project-converter-v1.mjs';

const audioExtensions=new Set(['mp3','wav','m4a','aac','ogg','opus','flac','webm']);
const imageExtensions=new Set(['png','jpg','jpeg','webp']);
const maxBytes=100*1024*1024;
function extension(name,type,kind){
  const byName=String(name||'').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const allowed=kind==='image'?imageExtensions:audioExtensions;
  if(allowed.has(byName))return byName;
  const byType={'audio/mpeg':'mp3','audio/wav':'wav','audio/x-wav':'wav','audio/mp4':'m4a','audio/aac':'aac','audio/ogg':'ogg','audio/opus':'opus','audio/flac':'flac','audio/webm':'webm','image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[String(type||'').split(';')[0].toLowerCase()];
  if(!byType||!allowed.has(byType))throw new Error('Format berkas belum didukung untuk render GPU.');
  return byType;
}
/** Collect only files already loaded in the editor. The caller owns these blobs;
 * this module never accepts a URL for the server to fetch. */
export async function prepareUserProject({scene,mainAudio=null,duration,fps=30,resolveMedia}) {
  if(typeof resolveMedia!=='function')throw new TypeError('Akses berkas proyek belum tersedia.');
  if(!scene||!Array.isArray(scene.clips))throw new TypeError('Proyek editor tidak valid.');
  const refs=new Map();
  for(const clip of scene.clips){
    if(clip.kind!=='audio')throw new Error('Proyek ini memiliki klip gambar atau video yang belum didukung.');
    if(typeof clip.src!=='string'||!clip.src)throw new Error('Berkas audio pada proyek belum tersedia.');
    if(!refs.has(clip.src))refs.set(clip.src,{name:clip.name||'',kind:'audio'});
  }
  if(mainAudio && !refs.has(mainAudio))refs.set(mainAudio,{name:'',kind:'audio'});
  if(scene.bgSrc){if(refs.has(scene.bgSrc))throw new Error('Berkas latar tidak dapat digunakan sebagai audio.');refs.set(scene.bgSrc,{name:'',kind:'image'})}
  if(refs.size>30)throw new Error('Maksimal 30 berkas audio untuk satu proyek.');
  // Check compatibility before loading files or transmitting anything.
  const placeholder=Object.fromEntries([...refs].map(([src,info],i)=>[src,`media/${info.kind}-${i+1}.${info.kind==='image'?'png':'wav'}`]));
  convertSimpleAudioProject({scene,mainAudio,duration,fps,assetPaths:placeholder});
  const assets=[], paths=Object.create(null); let total=0;
  for(const [src,info] of refs){
    const blob=await resolveMedia(src);
    if(!(blob instanceof Blob)||!Number.isSafeInteger(blob.size)||blob.size<=0)throw new Error('Berkas audio proyek tidak dapat dibaca.');
    total+=blob.size;
    if(total>maxBytes)throw new Error('Total berkas melebihi batas uji 100 MB.');
    const ext=extension(info.name,blob.type,info.kind), filePath=`media/${info.kind}-${assets.length+1}.${ext}`;
    paths[src]=filePath;
    assets.push({path:filePath,blob,source:src});
  }
  const project=convertSimpleAudioProject({scene,mainAudio,duration,fps,assetPaths:paths});
  return {version:1,indexTsx:project.indexTsx,width:project.width,height:project.height,fps:project.fps,frames:project.frames,duration:project.duration,assets,totalBytes:total};
}

/** Build a server manifest without leaking local blob URLs or accepting TSX code. */
export async function prepareUserUpload(options) {
  const prepared=await prepareUserProject(options), lookup=new Map(), assets=[];
  for(const [i,item] of prepared.assets.entries()){
    const id=`asset-${i+1}`,ext=item.path.split('.').pop();
    const digest=await crypto.subtle.digest('SHA-256',await item.blob.arrayBuffer());
    const sha256=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
    lookup.set(item.source,id);
    assets.push({id,ext,size:item.blob.size,sha256,blob:item.blob});
  }
  const clips=options.scene.clips.map(clip=>({id:clip.id,laneId:clip.laneId,kind:'audio',src:lookup.get(clip.src),start:clip.start,end:clip.end,trim:clip.trim??0,volume:clip.volume??1}));
  const scene={width:options.scene.width,height:options.scene.height,bgColor:options.scene.bgColor,bgDim:options.scene.bgDim??0,clips,lanes:[],...(options.scene.bgSrc?{bgSrc:lookup.get(options.scene.bgSrc),bgKind:'image',bgFit:options.scene.bgFit}: {})};
  const mainAudio=options.mainAudio?lookup.get(options.mainAudio):null;
  const manifest={scene,mainAudio,duration:prepared.duration,fps:prepared.fps,assets:assets.map(({blob,...metadata})=>metadata)};
  return {manifest,files:assets.map(({id,blob})=>({id,blob}))};
}
