import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,mkdir,writeFile,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ProjectStaging,clearOrphanDrafts} from './project-staging.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const manifest=b=>({scene:{width:640,height:360,bgColor:'#050b18',vis:{mode:'off'},fx:{kind:'none'},videoFx:{kind:'off'},playlistEffect:{kind:'off'},clips:[{id:'a',laneId:'audio-1',name:'x.wav',src:'asset-1',kind:'audio',start:0,end:1,trim:0,volume:1}],lanes:[]},duration:1,assets:[{id:'asset-1',ext:'wav',size:b.length,sha256:hash(b)}]});
test('loop assets remain private and only approved media may be used',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'gpu-loop-'));try{
  const service=new ProjectStaging(root),bytes=Buffer.from('test');
  const input={kind:'loop',visualId:'asset-1',audioId:'asset-2',duration:3,width:640,height:360,fps:24,assets:[{id:'asset-1',ext:'mp4',size:bytes.length,sha256:hash(bytes)},{id:'asset-2',ext:'wav',size:bytes.length,sha256:hash(bytes)}]};
  const draft=await service.create('alice',input);await service.upload('alice',draft.id,'asset-1',Readable.from([bytes]));await service.upload('alice',draft.id,'asset-2',Readable.from([bytes]));
  const d=service.describe('alice',draft.id);assert.equal(d.kind,'loop');assert.equal(d.loop.visual,'video-1.mp4');assert.equal(d.loop.audio,'audio-2.wav');assert.throws(()=>service.describe('bob',draft.id));
  await assert.rejects(service.create('alice',{...input,visualId:'asset-9'}));
 }finally{await rm(root,{recursive:true,force:true})}
});
test('only the owner can upload and complete a validated project',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'gpu-stage-'));try{
    const service=new ProjectStaging(root),bytes=Buffer.from('test sound'),draft=await service.create('alice',manifest(bytes));
    assert.throws(()=>service.ready('bob',draft.id),/akses ditolak/);
    await assert.rejects(service.upload('bob',draft.id,'asset-1',Readable.from([bytes])),/akses ditolak/);
    assert.equal(service.ready('alice',draft.id).ready,false);
    await service.upload('alice',draft.id,'asset-1',Readable.from([bytes]));
    assert.equal(service.ready('alice',draft.id).ready,true);
    await assert.rejects(service.upload('alice',draft.id,'asset-1',Readable.from([bytes])),/tidak dapat diunggah/);
  }finally{await rm(root,{recursive:true,force:true})}
});
test('rejects tampered media and oversized data without completing project',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'gpu-stage-'));try{
    const service=new ProjectStaging(root),bytes=Buffer.from('test sound'),draft=await service.create('alice',manifest(bytes));
    await assert.rejects(service.upload('alice',draft.id,'asset-1',Readable.from([Buffer.from('bad')])),/tidak sesuai/);
    await assert.rejects(service.upload('alice',draft.id,'asset-1',Readable.from([Buffer.alloc(bytes.length)])),/tidak sesuai/);
    await assert.rejects(service.upload('alice',draft.id,'asset-1',Readable.from([Buffer.alloc(bytes.length+1)])),/Ukuran/);
    assert.equal(service.ready('alice',draft.id).ready,false);
    await service.upload('alice',draft.id,'asset-1',Readable.from([bytes]));
    assert.equal(service.ready('alice',draft.id).ready,true);
  }finally{await rm(root,{recursive:true,force:true})}
});
test('expires projects and refuses unexpected assets or effects',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'gpu-stage-'));try{
    let time=0;const service=new ProjectStaging(root,{now:()=>time}),bytes=Buffer.from('x'),bad=manifest(bytes);bad.scene.fx.kind='snow';
    await assert.rejects(service.create('alice',bad),/belum didukung/);
    const extra=manifest(bytes);extra.assets.push({id:'asset-2',ext:'wav',size:1,sha256:hash(bytes)});
    await assert.rejects(service.create('alice',extra),/tidak cocok/);
    const draft=await service.create('alice',manifest(bytes));time=3600001;
    assert.throws(()=>service.ready('alice',draft.id),/akses ditolak/);
    await service.sweep();assert.equal(service.drafts.size,0);
  }finally{await rm(root,{recursive:true,force:true})}
});
test('concurrent drafts cannot bypass the per-owner limit',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'gpu-stage-'));try{
    const service=new ProjectStaging(root),bytes=Buffer.from('x');
    const created=await Promise.allSettled([service.create('alice',manifest(bytes)),service.create('alice',manifest(bytes)),service.create('alice',manifest(bytes))]);
    assert.equal(created.filter(x=>x.status==='fulfilled').length,2);
    assert.equal(created.filter(x=>x.status==='rejected').length,1);
  }finally{await rm(root,{recursive:true,force:true})}
});
test('startup cleanup removes only recognized private drafts',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'gpu-orphan-'));try{
    const service=new ProjectStaging(root),bytes=Buffer.from('x'),draft=await service.create('alice',manifest(bytes));
    await service.upload('alice',draft.id,'asset-1',Readable.from([bytes]));
    const protectedDir=path.join(root,'123e4567-e89b-42d3-a456-426614174000');await mkdir(protectedDir);await writeFile(path.join(protectedDir,'unrecognized.txt'),'keep');
    const result=await clearOrphanDrafts(root);assert.equal(result.removed,1);assert.equal(result.skipped,1);
    assert.ok((await stat(path.join(protectedDir,'unrecognized.txt'))).isFile());
  }finally{await rm(root,{recursive:true,force:true})}
});
