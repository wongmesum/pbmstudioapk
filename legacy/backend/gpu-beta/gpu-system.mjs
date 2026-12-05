import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import {ProjectStaging,clearOrphanDrafts} from './project-staging.mjs';
import {OutputStaging,clearPartialOutputs} from './output-staging.mjs';
import {TransferCapabilities} from './transfer-capabilities.mjs';
import {createTransferHttp} from './transfer-http.mjs';
import {RenderJobs} from './render-jobs.mjs';
import {GpuWorker} from './gpu-worker.mjs';
import {HiggsfieldRentalProvider} from './higgsfield-rental-provider.mjs';
import {createGpuMcpClient} from './gpu-mcp-client.mjs';
import {createGpuApi} from './gpu-api.mjs';

// Single backend instance only. Recovery is awaited before routes are exposed.
export async function createGpuSystem({dataDir,connection,resolveLicense,readJson,policyStore,providerFactory=null}) {
  if(!dataDir||typeof resolveLicense!=='function'||typeof readJson!=='function'||typeof policyStore?.read!=='function')throw Error('Sistem GPU belum siap.');
  const root=path.join(dataDir,'gpu-render-beta'),projectDir=path.join(root,'projects'),outputDir=path.join(root,'results');
  await mkdir(root,{recursive:true,mode:0o700});
  const projects=new ProjectStaging(projectDir),caps=new TransferCapabilities();let jobs,output;
  const storage={describe:(owner,id)=>projects.describe(owner,id),outputReady:(owner,id)=>output.outputReady(owner,id)};
  const provider=providerFactory?providerFactory({storage,capabilities:caps}):new HiggsfieldRentalProvider({call:createGpuMcpClient({connection}),storage,capabilities:caps,maxHourlyCredits:71,maxWorkSeconds:1800});
  jobs=new RenderJobs(path.join(root,'jobs.sqlite'),{provider});output=new OutputStaging(outputDir,jobs);
  await jobs.recover();
  await clearOrphanDrafts(projectDir);await clearPartialOutputs(outputDir);
  const worker=new GpuWorker({jobs,onError:()=>console.error('GPU worker failed to process a job.')});
  const cleanupTimer=setInterval(()=>{void projects.sweep().catch(()=>console.error('GPU draft cleanup failed.'))},5*60*1000);
  cleanupTimer.unref?.();
  const identity=async req=>{const policy=await policyStore.read();if(!policy.active||!policy.allowOverage)return null;const user=await resolveLicense(req);return user?.id===policy.testLicenseId?user:null};
  const getLimits=async()=>{const policy=await policyStore.read();return {enabled:policy.active===true&&policy.allowOverage===true,perJob:policy.perRenderCredits*100,perUser:Number.MAX_SAFE_INTEGER,total:Number.MAX_SAFE_INTEGER,maxDuration:3600,allowOverage:policy.allowOverage===true}};
  const api=createGpuApi({identity,projects,jobs,output,readJson,getLimits,quote:()=>provider.quote(),schedule:()=>worker.wake()});
  const transfer=createTransferHttp({capabilities:caps,maxOutputBytes:190*1024*1024,openRead:grant=>{const job=jobs.getInternal(grant.jobId);if(!job||job.state!=='running')throw Error('denied');return projects.openRead(job.owner,job.project_id,grant.assetId)},openWrite:grant=>output.openWrite(grant)});
  return {api,transfer,close(){clearInterval(cleanupTimer);worker.close();jobs.close()}};
}
