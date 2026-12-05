import {createHash,randomBytes} from 'node:crypto';
const digest=token=>createHash('sha256').update(token).digest('hex');

// Short-lived one-use capabilities for GPU workers. Send in Authorization,
// never in a URL; this class is not yet mounted on the live site.
export class TransferCapabilities {
  constructor({now=Date.now,max=1000}={}){this.now=now;this.max=max;this.entries=new Map()}
  issue({jobId,assetId,operation,ttlMs=300000}){
    if(typeof jobId!=='string'||!/^[a-zA-Z0-9-]{1,80}$/.test(jobId)||typeof assetId!=='string'||!/^(?:asset-[0-9]{1,3}|index|result)$/.test(assetId)||!['read','write'].includes(operation)||!Number.isSafeInteger(ttlMs)||ttlMs<1000||ttlMs>3600000)throw Error('Izin transfer tidak valid.');
    this.sweep();if(this.entries.size>=this.max)throw Error('Terlalu banyak transfer aktif.');
    const token=randomBytes(32).toString('base64url');this.entries.set(digest(token),{jobId,assetId,operation,expires:this.now()+ttlMs});return token;
  }
  consume(token,operation){
    if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))throw Error('Izin transfer tidak valid.');
    const key=digest(token),entry=this.entries.get(key);
    if(!entry||entry.expires<=this.now()||entry.operation!==operation)throw Error('Izin transfer tidak valid.');
    this.entries.delete(key);return {jobId:entry.jobId,assetId:entry.assetId,operation:entry.operation};
  }
  revokeJob(jobId){for(const [key,value] of this.entries)if(value.jobId===jobId)this.entries.delete(key)}
  sweep(){for(const [key,value] of this.entries)if(value.expires<=this.now())this.entries.delete(key)}
}
