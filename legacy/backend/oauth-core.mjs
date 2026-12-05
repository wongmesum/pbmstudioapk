// Development-only OAuth grant store. HTTP routing, user consent, and live
// license verification must be integrated before this can be exposed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const random=()=>crypto.randomBytes(32).toString('base64url');
const verifierPattern=/^[A-Za-z0-9._~-]{43,128}$/;
const pkcePattern=/^[A-Za-z0-9_-]{43}$/;
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;

export function createGrantStore({filename,resource,clientId,redirectUri,isActive,clock=()=>Date.now()}) {
  if(typeof isActive!=='function'||!resource||!clientId||!redirectUri)throw Error('Konfigurasi otorisasi tidak lengkap');
  if(filename!==':memory:'){const fd=fs.openSync(filename,'a',0o600);fs.closeSync(fd);fs.chmodSync(filename,0o600)}
  const db=new DatabaseSync(filename);
  db.exec('PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; PRAGMA busy_timeout=5000;');
  db.exec(`CREATE TABLE IF NOT EXISTS grants (hash TEXT PRIMARY KEY, subject TEXT NOT NULL, challenge TEXT NOT NULL, redirect TEXT NOT NULL, client TEXT NOT NULL, resource TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, family TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL, client TEXT NOT NULL, resource TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS tokens_family ON tokens(family);`);
  const transaction=fn=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result}catch(error){db.exec('ROLLBACK');throw error}};
  function cleanup(){db.prepare('DELETE FROM grants WHERE expires<=?').run(clock());db.prepare('DELETE FROM tokens WHERE expires<=?').run(clock())}
  function validateSubject(subject){if(!subject||typeof subject!=='object'||typeof subject.licenseId!=='string'||!subject.licenseId||!/^[a-f0-9]{64}$/.test(subject.sessionHash||'')||typeof subject.deviceId!=='string'||!subject.deviceId||subject.deviceId.length>512||typeof subject.deviceLock!=='string'||!subject.deviceLock||subject.deviceLock.length>512)throw Error('Identitas lisensi tidak valid');return JSON.stringify({licenseId:subject.licenseId,sessionHash:subject.sessionHash,deviceId:subject.deviceId,deviceLock:subject.deviceLock,hardwareId:subject.hardwareId||null})}
  function assertClient(input){if(input.clientId!==clientId||input.redirectUri!==redirectUri||input.resource!==resource)throw Error('Klien, alamat kembali, atau resource tidak valid')}
  function active(subject){try{return isActive(JSON.parse(subject))===true}catch{return false}}
  function issue({clientId:cid,redirectUri:redirect,resource:aud,challenge,subject}){
    assertClient({clientId:cid,redirectUri:redirect,resource:aud});if(!pkcePattern.test(challenge||''))throw Error('PKCE tidak valid');const serialized=validateSubject(subject);if(!active(serialized))throw Error('Sesi lisensi tidak berlaku');
    return transaction(()=>{cleanup();if(db.prepare('SELECT count(*) AS n FROM grants').get().n>=10000||db.prepare('SELECT count(*) AS n FROM grants WHERE subject=?').get(serialized).n>=10)throw Error('Terlalu banyak permintaan otorisasi');const code=random();db.prepare('INSERT INTO grants VALUES (?,?,?,?,?,?,?)').run(digest(code),serialized,challenge,redirect,cid,aud,clock()+120000);return code});
  }
  function tokens(subject,client,aud,family=random()){
    const access=random(),refresh=random(),now=clock();const stmt=db.prepare('INSERT INTO tokens(hash,family,kind,subject,client,resource,expires) VALUES(?,?,?,?,?,?,?)');
    stmt.run(digest(access),family,'access',subject,client,aud,now+3600000);stmt.run(digest(refresh),family,'refresh',subject,client,aud,now+30*86400000);
    return {access_token:access,token_type:'Bearer',expires_in:3600,refresh_token:refresh,scope:'studio:use'};
  }
  function exchange({code,verifier,clientId:cid,redirectUri:redirect,resource:aud}){
    assertClient({clientId:cid,redirectUri:redirect,resource:aud});if(!tokenPattern.test(code||'')||!verifierPattern.test(verifier||''))throw Error('Kode atau PKCE tidak valid');
    return transaction(()=>{const row=db.prepare('SELECT * FROM grants WHERE hash=?').get(digest(code));if(!row||row.expires<=clock()||row.client!==cid||row.redirect!==redirect||row.resource!==aud||crypto.createHash('sha256').update(verifier).digest('base64url')!==row.challenge||!active(row.subject))throw Error('Kode tidak berlaku');db.prepare('DELETE FROM grants WHERE hash=?').run(digest(code));return tokens(row.subject,cid,aud)});
  }
  function refresh({refreshToken,clientId:cid,resource:aud}){
    if(cid!==clientId||aud!==resource||!tokenPattern.test(refreshToken||''))throw Error('Permintaan tidak valid');
    // Commit replay-family revocation before reporting an invalid grant.
    const result=transaction(()=>{const row=db.prepare('SELECT * FROM tokens WHERE hash=? AND kind=?').get(digest(refreshToken),'refresh');if(!row||row.client!==cid||row.resource!==aud)return null;if(row.used){db.prepare('DELETE FROM tokens WHERE family=?').run(row.family);return null}if(row.expires<=clock()||!active(row.subject))return null;db.prepare('UPDATE tokens SET used=1 WHERE hash=?').run(digest(refreshToken));return tokens(row.subject,cid,aud,row.family)});
    if(!result)throw Error('Sesi tidak berlaku');return result;
  }
  function authenticate(accessToken){if(!tokenPattern.test(accessToken||''))return null;const row=db.prepare('SELECT * FROM tokens WHERE hash=? AND kind=?').get(digest(accessToken),'access');if(!row||row.expires<=clock()||row.resource!==resource||row.client!==clientId||!active(row.subject))return null;return JSON.parse(row.subject)}
  function revokeSubject(licenseId){return transaction(()=>{let count=0;for(const row of db.prepare('SELECT hash,subject FROM tokens').all()){if(JSON.parse(row.subject).licenseId===licenseId)count+=Number(db.prepare('DELETE FROM tokens WHERE hash=?').run(row.hash).changes)}for(const row of db.prepare('SELECT hash,subject FROM grants').all())if(JSON.parse(row.subject).licenseId===licenseId)db.prepare('DELETE FROM grants WHERE hash=?').run(row.hash);return count})}
  function close(){db.close()}
  return {issue,exchange,refresh,authenticate,revokeSubject,close};
}
