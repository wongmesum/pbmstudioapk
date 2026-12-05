import {mkdir,open,readFile,rename,unlink} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import path from 'node:path';

// Policy is fail-closed. Beta activation is explicitly restricted to the
// named test license and records the owner's approval of possible overage.
export function createGpuPolicyStore(filename){
  async function read(){
    let data;
    try{data=JSON.parse(await readFile(filename,'utf8'))}catch(error){if(error.code==='ENOENT')return {configured:false,active:false};throw Error('Konfigurasi GPU tidak dapat dibaca.')}
    if(data.perRenderCredits!==71||data.idleMinutes!==5||data.stopOnComplete!==true)throw Error('Konfigurasi GPU tidak valid.');
    if(data.version===1&&data.active===false)return {configured:true,active:false,perRenderCredits:71,idleMinutes:5,stopOnComplete:true};
    if(data.version===2&&data.active===true&&data.allowOverage===true&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(data.testLicenseId||''))return {configured:true,active:true,perRenderCredits:71,idleMinutes:5,stopOnComplete:true,allowOverage:true,testLicenseId:data.testLicenseId};
    throw Error('Konfigurasi GPU tidak valid.');
  }
  async function initialize(){
    await mkdir(path.dirname(filename),{recursive:true,mode:0o700});
    let handle;
    try{handle=await open(filename,'wx',0o600);await handle.writeFile(JSON.stringify({version:1,active:false,perRenderCredits:71,idleMinutes:5,stopOnComplete:true})+'\n');await handle.sync()}
    catch(error){if(error.code==='EEXIST')return read();throw error}
    finally{if(handle)await handle.close()}
    return read();
  }
  async function activateForTesting(testLicenseId){
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(testLicenseId||''))throw Error('Lisensi uji tidak valid.');
    const old=await read();if(!old.configured)throw Error('Pengaturan GPU belum disiapkan.');
    if(old.active){if(old.testLicenseId!==testLicenseId)throw Error('Lisensi uji berbeda sudah terpasang.');return old}
    const data={version:2,active:true,perRenderCredits:71,idleMinutes:5,stopOnComplete:true,allowOverage:true,testLicenseId};
    const tmp=filename+'.'+randomBytes(8).toString('hex')+'.tmp';let handle;
    try{handle=await open(tmp,'wx',0o600);await handle.writeFile(JSON.stringify(data)+'\n');await handle.sync();await handle.close();handle=null;await rename(tmp,filename)}
    finally{if(handle)await handle.close();await unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e})}
    return read();
  }
  return {read,initialize,activateForTesting};
}
