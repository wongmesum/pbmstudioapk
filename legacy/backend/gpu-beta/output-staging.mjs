import {createReadStream,createWriteStream} from 'node:fs';
import {mkdir,open,rename,stat,unlink,readdir,lstat} from 'node:fs/promises';
import path from 'node:path';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const partial=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.partial$/;

// Run only on single-worker startup, after recovering interrupted GPU jobs.
export async function clearPartialOutputs(root){
  const dir=path.resolve(root);await mkdir(dir,{recursive:true,mode:0o700});let removed=0;
  for(const entry of await readdir(dir,{withFileTypes:true})){
    if(!partial.test(entry.name)||!entry.isFile())continue;
    const target=path.join(dir,entry.name),info=await lstat(target);if(!info.isFile())throw Error('Hasil sementara tidak valid.');
    await unlink(target);removed++;
  }
  return removed;
}

// Private test storage; retention and orphan cleanup are still required.
export class OutputStaging {
  constructor(root,jobs){this.root=path.resolve(root);this.jobs=jobs}
  async openWrite({jobId,assetId}){
    const job=this.jobs.getInternal(jobId);
    if(!uuid.test(jobId)||assetId!=='result'||!job||job.state!=='running')throw Error('Hasil tidak dapat diterima.');
    await mkdir(this.root,{recursive:true,mode:0o700});
    const tmp=path.join(this.root,`${jobId}.partial`),dest=path.join(this.root,`${jobId}.mp4`);
    const stream=createWriteStream(tmp,{flags:'wx',mode:0o600});
    return {stream,commit:async(bytes)=>{
      if(!Number.isSafeInteger(bytes)||bytes<12||this.jobs.getInternal(jobId)?.state!=='running')throw Error('Hasil tidak valid.');
      const file=await open(tmp,'r');let head;
      try{head=Buffer.alloc(12);const read=await file.read(head,0,12,0);if(read.bytesRead!==12||head.toString('ascii',4,8)!=='ftyp')throw Error('Hasil bukan MP4.')}finally{await file.close()}
      await rename(tmp,dest);
    },abort:async()=>{await unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e})}};
  }
  async outputReady(owner,jobId){
    const job=this.jobs.getInternal(jobId);if(!uuid.test(jobId)||!job||job.owner!==owner)return false;
    try{const info=await stat(path.join(this.root,`${jobId}.mp4`));return info.isFile()&&info.size>=12}catch(error){if(error.code==='ENOENT')return false;throw error}
  }
  async openRead(owner,jobId){
    const visible=this.jobs.get(owner,jobId);
    if(!visible.artifactReady||!await this.outputReady(owner,jobId))throw Error('Hasil belum siap.');
    const filename=path.join(this.root,`${jobId}.mp4`),info=await stat(filename);
    return {stream:createReadStream(filename),size:info.size};
  }
}
