// Integrate inside the Studio backend, where the live in-memory store exists.
// No raw license token is persisted in an OAuth grant.
import crypto from 'node:crypto';
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const sameIds=(row,id)=>Boolean(id&&[row.device_id,row.hardware_id,row.device_lock,...(row.alt_ids||[])].filter(Boolean).includes(id));
function sessionCookie(req){for(const segment of String(req.headers.cookie||'').split(';')){const i=segment.indexOf('=');if(i>=0&&segment.slice(0,i).trim()==='studio_license')return segment.slice(i+1).trim()}return ''}
export function createLicenseOAuth({getStore,clock=()=>Date.now()}){
  if(typeof getStore!=='function')throw Error('License store unavailable');
  function isActive(subject){
    if(!subject||!/^[a-f0-9]{64}$/.test(subject.sessionHash||''))return false;
    const store=getStore(),entry=store.licenseSessions?.[subject.sessionHash];if(!entry||!Number.isFinite(entry.expires)||entry.expires<=clock()||entry.licenseId!==subject.licenseId)return false;
    const row=store.licenses?.find(item=>item.id===subject.licenseId);return Boolean(row&&!row.revoked&&(!row.expires_at||row.expires_at>clock())&&sameIds(row,subject.deviceId)&&subject.deviceLock===(row.device_lock||row.hardware_id));
  }
  function resolveSession(req,deviceId){
    const token=sessionCookie(req);if(!/^[a-f0-9]{64}$/.test(token)||!/^[0-9a-f]{32,128}$/.test(deviceId||''))return null;
    const sessionHash=hash(token),store=getStore(),entry=store.licenseSessions?.[sessionHash];if(!entry)return null;
    const row=store.licenses?.find(item=>item.id===entry.licenseId);if(!row)return null;
    const subject={licenseId:row.id,sessionHash,deviceId,deviceLock:row.device_lock||row.hardware_id,hardwareId:row.hardware_id||null};
    return isActive(subject)?subject:null;
  }
  return {isActive,resolveSession};
}
