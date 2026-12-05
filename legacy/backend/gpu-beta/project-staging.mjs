import {createHash,randomUUID} from 'node:crypto';
import {mkdir,open,rename,unlink,rmdir,readdir,lstat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {Readable} from 'node:stream';
import path from 'node:path';
import {convertSimpleAudioProject} from './project-converter.mjs';
import {loopRenderPlan} from './loop-render-plan.mjs';

const audioExtensions=new Set(['mp3','wav','m4a','aac','ogg','opus','flac','webm']);
const imageExtensions=new Set(['png','jpg','jpeg','webp']);
const videoExtensions=new Set(['mp4','mov','webm','mkv']);
const maxBytes=100*1024*1024;
const fail=()=>{throw new Error('Proyek tidak ditemukan atau akses ditolak.')};
const draftName=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const draftFile=/^(?:(?:audio-[0-9]{1,3}\.(?:mp3|wav|m4a|aac|ogg|opus|flac|webm)|image-[0-9]{1,3}\.(?:png|jpg|jpeg|webp)|video-[0-9]{1,3}\.(?:mp4|mov|webm|mkv))|\.upload-[0-9a-f-]{36})$/;

// Invoke once at startup, only after interrupted GPU jobs have been recovered
// and before this instance accepts requests. Unknown files are never removed.
export async function clearOrphanDrafts(root){
  const resolved=path.resolve(root);await mkdir(resolved,{recursive:true,mode:0o700});let removed=0,skipped=0;
  for(const entry of await readdir(resolved,{withFileTypes:true})){
    if(!draftName.test(entry.name)||!entry.isDirectory()){skipped++;continue}
    const dir=path.join(resolved,entry.name),contents=await readdir(dir,{withFileTypes:true});
    if(contents.some(x=>!draftFile.test(x.name)||!x.isFile())){skipped++;continue}
    for(const file of contents){const target=path.join(dir,file.name),info=await lstat(target);if(!info.isFile())throw Error('Berkas sementara tidak valid.');await unlink(target)}
    await rmdir(dir);removed++;
  }
  return {removed,skipped};
}

// Isolated prototype: GPU execution and HTTP mounting are intentionally absent.
// Draft ownership is checked on every operation; bytes never become public URLs.
export class ProjectStaging {
  constructor(root,{now=Date.now}={}){this.root=path.resolve(root);this.now=now;this.drafts=new Map();this.pending=new Map()}
  async create(owner,{scene,mainAudio=null,duration,fps=30,assets,kind,visualId,audioId,width,height}){
    if(typeof owner!=='string'||!owner||!Array.isArray(assets)||!assets.length||assets.length>30)throw Error('Data proyek tidak valid.');
    if([...this.drafts.values()].filter(x=>x.owner===owner&&x.expires>this.now()).length+(this.pending.get(owner)||0)>=2)throw Error('Terlalu banyak proyek yang belum selesai.');
    let total=0;const refs=Object.create(null),files=new Map();
    for(const [i,asset] of assets.entries()){
      const type=kind==='loop'?(asset?.id===visualId?(imageExtensions.has(asset?.ext)?'image':videoExtensions.has(asset?.ext)?'video':null):asset?.id===audioId&&audioExtensions.has(asset?.ext)?'audio':null):imageExtensions.has(asset?.ext)?'image':audioExtensions.has(asset?.ext)?'audio':null;
      if(!asset||typeof asset.id!=='string'||!/^asset-[0-9]{1,3}$/.test(asset.id)||files.has(asset.id)||!type||!Number.isSafeInteger(asset.size)||asset.size<=0||!/^[a-f0-9]{64}$/.test(asset.sha256))throw Error('Data berkas tidak valid.');
      total+=asset.size;if(total>maxBytes)throw Error('Total berkas melebihi 100 MB.');
      const file=`${type}-${i+1}.${asset.ext}`;refs[asset.id]=`media/${file}`;
      files.set(asset.id,{file,size:asset.size,sha256:asset.sha256,ready:false,busy:false});
    }
    let project;
    if(kind==='loop'){
      if(!refs[visualId]||(audioId&&!refs[audioId])||visualId===audioId||files.size!==(audioId?2:1))throw Error('Berkas loop tidak cocok.');
      const loop={visual:refs[visualId].slice(6),audio:audioId?refs[audioId].slice(6):null,duration,width,height,fps};
      loopRenderPlan(loop);project={kind:'loop',duration,loop,media:Object.values(refs)};
    } else {if(kind!==undefined)throw Error('Jenis proyek tidak valid.');project=convertSimpleAudioProject({scene,mainAudio,duration,fps,assetPaths:refs});}
    const used=new Set(project.media);
    if(used.size!==files.size||[...files.values()].some(f=>!used.has(`media/${f.file}`)))throw Error('Daftar berkas tidak cocok dengan proyek.');
    const id=randomUUID(),dir=path.join(this.root,id);
    this.pending.set(owner,(this.pending.get(owner)||0)+1);
    try {await mkdir(dir,{recursive:true,mode:0o700});this.drafts.set(id,{id,owner,dir,project,files,expires:this.now()+60*60*1000})}
    finally {const pending=this.pending.get(owner)-1;if(pending)this.pending.set(owner,pending);else this.pending.delete(owner)}
    return {id,expiresIn:3600,files:[...files.keys()]};
  }
  get(owner,id){const draft=this.drafts.get(id);if(!draft||draft.owner!==owner||draft.expires<=this.now())fail();return draft}
  async upload(owner,id,assetId,readable){
    const draft=this.get(owner,id),file=draft.files.get(assetId);
    if(!file||file.busy||file.ready)throw Error('Berkas tidak dapat diunggah.');
    file.busy=true;const tmp=path.join(draft.dir,`.upload-${randomUUID()}`),dest=path.join(draft.dir,file.file);
    let handle;
    try{
      handle=await open(tmp,'wx',0o600);const hash=createHash('sha256');let size=0;
      for await(const raw of readable){
        const chunk=Buffer.from(raw);size+=chunk.length;if(size>file.size)throw Error('Ukuran berkas tidak sesuai.');
        hash.update(chunk);let offset=0;while(offset<chunk.length){const written=await handle.write(chunk,offset,chunk.length-offset);if(!written.bytesWritten)throw Error('Gagal menyimpan berkas.');offset+=written.bytesWritten}
      }
      if(size!==file.size||hash.digest('hex')!==file.sha256)throw Error('Berkas rusak atau tidak sesuai.');
      await handle.sync();await handle.close();handle=null;
      this.get(owner,id);await rename(tmp,dest);file.ready=true;
      return {ok:true};
    } finally {if(handle)await handle.close().catch(()=>{});await unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e});file.busy=false}
  }
  ready(owner,id){const draft=this.get(owner,id);return {ready:[...draft.files.values()].every(x=>x.ready),expiresAt:draft.expires}}
  describe(owner,id){const draft=this.get(owner,id);return {ready:this.ready(owner,id).ready,kind:draft.project.kind,loop:draft.project.loop,assets:[...draft.files].map(([assetId,file])=>({id:assetId,file:file.file}))}}
  openRead(owner,id,assetId){
    const draft=this.get(owner,id);
    if(!this.ready(owner,id).ready)throw Error('Berkas proyek belum lengkap.');
    if(assetId==='index'){const bytes=Buffer.from(draft.project.indexTsx);return {stream:Readable.from([bytes]),size:bytes.length}}
    const file=draft.files.get(assetId);if(!file||!file.ready)throw Error('Berkas tidak ditemukan.');
    return {stream:createReadStream(path.join(draft.dir,file.file)),size:file.size};
  }
  async discard(owner,id){
    const draft=this.drafts.get(id);if(!draft||draft.owner!==owner)fail();
    if([...draft.files.values()].some(x=>x.busy))throw Error('Unggahan masih berjalan.');
    for(const file of draft.files.values())await unlink(path.join(draft.dir,file.file)).catch(e=>{if(e.code!=='ENOENT')throw e});
    await rmdir(draft.dir);this.drafts.delete(id);
    return {ok:true};
  }
  async sweep(){for(const [id,draft] of this.drafts)if(draft.expires<=this.now()&&![...draft.files.values()].some(x=>x.busy))await this.discard(draft.owner,id)}
}
