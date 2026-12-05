import {makeNvidiaRenderScript} from './nvidia-render-script.mjs';
import {makeNvidiaBootstrap} from './nvidia-bootstrap.mjs';
import {makeLoopRenderScript} from './loop-render-script.mjs';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// This adapter remains in the test environment until durable scheduling,
// transfer endpoints, admin limits, and recovery are integrated and verified.
export class HiggsfieldRentalProvider {
  constructor({call,storage,capabilities,sleep=pause,maxHourlyCredits=71,maxWorkSeconds=1800}) {
    if(typeof call!=='function'||!storage||!capabilities||typeof sleep!=='function'||!Number.isFinite(maxHourlyCredits)||maxHourlyCredits<=0||!Number.isInteger(maxWorkSeconds)||maxWorkSeconds<30||maxWorkSeconds>3200)throw Error('Konfigurasi GPU tidak valid.');
    Object.assign(this,{call,storage,capabilities,sleep,maxHourlyCredits,maxWorkSeconds});
  }
  quote(){
    // Includes the configured work window, startup allowance, and the idle
    // auto-pause window. A stopped/unreachable box still needs monitoring.
    return {reserveCredits:Math.ceil(this.maxHourlyCredits*(this.maxWorkSeconds+90+300+10)*100/3600),providerEnforcedCap:false};
  }
  async start({jobId,idempotencyKey,maxCredits}) {
    if(!uuid.test(jobId)||idempotencyKey!==jobId||!Number.isSafeInteger(maxCredits)||maxCredits<this.quote().reserveCredits)throw Error('Batas pekerjaan tidak valid.');
    const rental=await this.call('gpu_rent',{gpu_type:'L40S',gpu_count:1,kind:'desktop',auto_pause_minutes:5,max_credits_per_hour:this.maxHourlyCredits,idempotency_key:jobId});
    if(!uuid.test(rental?.session_id||''))throw Error('Sesi GPU tidak tersedia.');
    return {sessionId:rental.session_id};
  }
  async execute({jobId,owner,projectId,sessionId}) {
    if(!uuid.test(jobId)||!uuid.test(sessionId)||!uuid.test(projectId)||typeof owner!=='string'||!owner)throw Error('Pekerjaan GPU tidak valid.');
    try {
      let available=false;
      for(let i=0;i<18;i++){
        const state=await this.call('gpu_rental',{session_id:sessionId});
        if(['working','running','ready'].includes(state?.status)){available=true;break}
        if(['ended','failed','stopped','error'].includes(state?.status))throw Error('Komputer GPU tidak tersedia.');
        await this.sleep(5000);
      }
      if(!available)throw Error('Komputer GPU tidak siap.');
      const descriptor=await this.storage.describe(owner,projectId);
      if(!descriptor?.ready||!Array.isArray(descriptor.assets))throw Error('Proyek belum siap.');
      const token=(assetId,operation)=>this.capabilities.issue({jobId,assetId,operation,ttlMs:Math.min(3600000,(this.maxWorkSeconds+120)*1000)});
      const files=descriptor.assets.map(asset=>({file:asset.file,token:token(asset.id,'read')}));
      const script=descriptor.kind==='loop'?makeLoopRenderScript({jobId,assets:files,loop:descriptor.loop,resultToken:token('result','write')}):makeNvidiaRenderScript({jobId,assets:files,indexToken:token('index','read'),resultToken:token('result','write')});
      const bootstrap=makeNvidiaBootstrap({jobId,worker:script});
      const encoded=Buffer.from(bootstrap).toString('base64');
      const file=`/tmp/studio-gpu-${jobId}`;
      // The timeout runs on the GPU box itself, so a VPS disconnect cannot
      // leave the rendering process running indefinitely. Higgsfield's idle
      // auto-pause is the separate fallback for stopping the rental.
      const command=[`printf %s '${encoded}' | base64 -d > '${file}.sh'`,`chmod 700 '${file}.sh'`,`nohup bash -c 'timeout --signal=TERM --kill-after=10 ${this.maxWorkSeconds} bash "${file}.sh" > "${file}.log" 2>&1; echo $? > "${file}.exit"' >/dev/null 2>&1 </dev/null &`,'echo STARTED'].join('\n');
      const launched=await this.call('gpu_rental_exec',{session_id:sessionId,command,timeout_s:30});
      if(launched?.exit_code!==0)throw Error('Render tidak dapat dimulai.');
      for(let i=0;i<Math.ceil(this.maxWorkSeconds/5);i++){
        await this.sleep(5000);
        const poll=await this.call('gpu_rental_exec',{session_id:sessionId,command:`if [ -f '${file}.exit' ]; then printf 'EXIT='; cat '${file}.exit'; else echo RUNNING; fi`,timeout_s:15});
        const match=String(poll?.stdout||'').match(/^EXIT=(\d+)\s*$/m);
        if(match){
          if(match[1]!=='0'||!await this.storage.outputReady(owner,jobId))throw Error('Render atau pengiriman hasil gagal.');
          return {artifact:jobId};
        }
      }
      throw Error('Waktu render habis.');
    } finally {this.capabilities.revokeJob(jobId)}
  }
  async stop({sessionId}) {
    if(!uuid.test(sessionId))throw Error('Sesi GPU tidak valid.');
    const state=await this.call('gpu_rental_stop',{session_id:sessionId});
    const credits=state?.billing?.credits_spent;
    if(state?.status!=='ended'||!Number.isFinite(credits)||credits<0)throw Error('Penghentian GPU belum terkonfirmasi.');
    return {stopped:true,actualCredits:Math.ceil(credits*100)};
  }
}
