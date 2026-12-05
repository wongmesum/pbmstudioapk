import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {PER_RENDER_LIMIT_UNITS} from './render-limits.mjs';

const nonnegative=n=>Number.isSafeInteger(n)&&n>=0;
const activeStates=['reserved','starting','running','stopping','cleanup_required','start_unknown'];
const safeError=()=> 'Render belum selesai. Periksa status dan hubungi admin jika diperlukan.';

// The provider and the quote are supplied by trusted server code, never by the browser.
// Amounts are hundredths of a credit. This prototype is not mounted on the live site.
export class RenderJobs {
  constructor(filename,{provider,now=Date.now}) {
    if(!provider||!['start','execute','stop'].every(k=>typeof provider[k]==='function'))throw Error('GPU provider tidak lengkap.');
    this.provider=provider;this.now=now;this.running=new Map();this.db=new DatabaseSync(filename);
    this.db.exec(`PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS gpu_jobs (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, period TEXT NOT NULL,
      state TEXT NOT NULL, reserved INTEGER NOT NULL, actual INTEGER,
      session_id TEXT, artifact TEXT, project_id TEXT NOT NULL, message TEXT, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );`);
  }
  enqueue({owner,license,period,projectId,durationSeconds,quote,limits}) {
    if(typeof owner!=='string'||!owner||typeof period!=='string'||!/^\d{4}-\d{2}$/.test(period)||typeof projectId!=='string'||!/^[a-zA-Z0-9-]{1,80}$/.test(projectId))throw Error('Data proyek tidak valid.');
    if(!license?.active||license.tier!=='ultimate_pro')throw Error('Paket Ultimate Pro aktif diperlukan.');
    if(quote?.providerEnforcedCap!==true&&limits?.allowOverage!==true)throw Error('Layanan belum menjamin batas kredit per render.');
    if(!limits?.enabled||!nonnegative(limits.perJob)||!nonnegative(limits.perUser)||!nonnegative(limits.total)||!nonnegative(limits.maxDuration)||!nonnegative(quote?.reserveCredits)||quote.reserveCredits===0||!nonnegative(durationSeconds)||durationSeconds===0||durationSeconds>limits.maxDuration||quote.reserveCredits>Math.min(limits.perJob,PER_RENDER_LIMIT_UNITS))throw Error('Batas render GPU tidak terpenuhi.');
    const id=randomUUID(),stamp=this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const sums=this.db.prepare(`SELECT COALESCE(SUM(CASE WHEN owner=? THEN COALESCE(actual,reserved) ELSE 0 END),0) AS user_total, COALESCE(SUM(COALESCE(actual,reserved)),0) AS all_total FROM gpu_jobs WHERE period=? AND state!='released'`).get(owner,period);
      const jobs=this.db.prepare(`SELECT count(*) AS count FROM gpu_jobs WHERE owner=? AND state IN (${activeStates.map(()=>'?').join(',')})`).get(owner,...activeStates);
      if(jobs.count||sums.user_total+quote.reserveCredits>limits.perUser||sums.all_total+quote.reserveCredits>limits.total)throw Error('Batas penggunaan GPU tercapai.');
      this.db.prepare('INSERT INTO gpu_jobs(id,owner,period,state,reserved,project_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id,owner,period,'reserved',quote.reserveCredits,projectId,stamp,stamp);
      this.db.exec('COMMIT');return {id,state:'reserved'};
    } catch(e){this.db.exec('ROLLBACK');throw e}
  }
  get(owner,id){const row=this.db.prepare('SELECT * FROM gpu_jobs WHERE id=? AND owner=?').get(id,owner);if(!row)throw Error('Pekerjaan tidak ditemukan.');return {id:row.id,state:row.state,reserved:row.reserved,actual:row.actual,message:row.state==='completed'?null:row.message&&row.state!=='reserved'?safeError():null,artifactReady:row.state==='completed'&&!!row.artifact}}
  getInternal(id){return this.db.prepare('SELECT * FROM gpu_jobs WHERE id=?').get(id)||null}
  latest(owner){const row=this.db.prepare('SELECT id FROM gpu_jobs WHERE owner=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(owner);return row?this.get(owner,row.id):null}
  nextReserved(){return this.db.prepare("SELECT id,owner FROM gpu_jobs WHERE state='reserved' ORDER BY created_at LIMIT 1").get()||null}
  set(id,state,extra={}){this.db.prepare('UPDATE gpu_jobs SET state=?,session_id=COALESCE(?,session_id),actual=COALESCE(?,actual),artifact=COALESCE(?,artifact),message=COALESCE(?,message),updated_at=? WHERE id=?').run(state,extra.sessionId??null,extra.actual??null,extra.artifact??null,extra.message??null,this.now(),id)}
  async run(owner,id){
    if(this.running.has(id))return this.running.get(id);
    const row=this.db.prepare('SELECT * FROM gpu_jobs WHERE id=? AND owner=?').get(id,owner);
    if(!row||row.state!=='reserved')throw Error('Pekerjaan tidak siap dijalankan.');
    const claimed=this.db.prepare("UPDATE gpu_jobs SET state='starting',updated_at=? WHERE id=? AND owner=? AND state='reserved'").run(this.now(),id,owner);
    if(claimed.changes!==1)throw Error('Pekerjaan sudah diproses.');
    const work=this.perform(row);this.running.set(id,work);
    try{return await work}finally{this.running.delete(id)}
  }
  async perform(row){
    let sessionId=null,artifact=null,failed=false,stopResult=null;
    try {
      const result=await this.provider.start({jobId:row.id,idempotencyKey:row.id,maxCredits:row.reserved});
      if(!result?.sessionId||typeof result.sessionId!=='string')throw Error('GPU session unavailable');
      sessionId=result.sessionId;this.set(row.id,'running',{sessionId});
      const render=await this.provider.execute({jobId:row.id,owner:row.owner,projectId:row.project_id,sessionId});
      if(typeof render?.artifact!=='string'||!render.artifact)throw Error('Render result unavailable');
      artifact=render.artifact;
    } catch {failed=true}
    if(!sessionId){this.set(row.id,'start_unknown',{message:safeError()});return this.get(row.owner,row.id)}
    this.set(row.id,'stopping');
    try{stopResult=await this.provider.stop({jobId:row.id,sessionId})}catch{}
    if(!stopResult?.stopped||!nonnegative(stopResult.actualCredits)){
      this.set(row.id,'cleanup_required',{message:safeError()});return this.get(row.owner,row.id);
    }
    this.set(row.id,failed?'failed':'completed',{actual:stopResult.actualCredits,...(!failed?{artifact}:{}),message:failed?safeError():null});
    return this.get(row.owner,row.id);
  }
  async recover(){
    // Project uploads are held by the previous process. A never-started job
    // can be released safely; started jobs must be stopped or kept reserved.
    const reserved=this.db.prepare("SELECT * FROM gpu_jobs WHERE state='reserved'").all();
    for(const row of reserved)this.set(row.id,'failed',{actual:0,message:safeError()});
    const rows=this.db.prepare("SELECT * FROM gpu_jobs WHERE state IN ('starting','running','stopping','cleanup_required')").all();
    for(const row of rows){
      if(!row.session_id){this.set(row.id,'start_unknown',{message:safeError()});continue}
      let result;try{result=await this.provider.stop({jobId:row.id,sessionId:row.session_id})}catch{}
      if(result?.stopped&&nonnegative(result.actualCredits))this.set(row.id,'failed',{actual:result.actualCredits,message:safeError()});
      else this.set(row.id,'cleanup_required',{message:safeError()});
    }
  }
  close(){this.db.close()}
}
