import {pipeline} from 'node:stream/promises';
const ORIGIN='https://studio.bangalimin.com';
const uuid='[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const projectPath=new RegExp(`^/bangalimin/api/gpu/projects/(${uuid})$`);
const assetPath=new RegExp(`^/bangalimin/api/gpu/projects/(${uuid})/assets/(asset-[0-9]{1,3})$`);
const jobPath=new RegExp(`^/bangalimin/api/gpu/jobs/(${uuid})$`);
const resultPath=new RegExp(`^/bangalimin/api/gpu/jobs/(${uuid})/result$`);

// These routes require a server-verified license and are not mounted in production.
export function createGpuApi({identity,projects,jobs,output=null,readJson,getLimits,quote,schedule=()=>{},now=Date.now}){
  if(![identity,readJson,getLimits,quote].every(x=>typeof x==='function')||!projects||!jobs)throw Error('GPU API belum siap.');
  const reply=(res,status,value)=>{if(!res.headersSent){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value))}};
  return async function gpuApi(req,res){
    let user;
    try{user=await identity(req)}catch{return reply(res,401,{message:'Sesi lisensi diperlukan.'})}
    if(!user?.id||!user?.active||user.tier!=='ultimate_pro')return reply(res,403,{message:'Paket Ultimate Pro aktif diperlukan.'});
    if(['POST','PUT'].includes(req.method)&&req.headers.origin!==ORIGIN)return reply(res,403,{message:'Asal permintaan tidak valid.'});
    const pathname=new URL(req.url,ORIGIN).pathname;
    try{
      if(req.method==='POST'&&pathname==='/bangalimin/api/gpu/projects'){
        if(!String(req.headers['content-type']||'').toLowerCase().startsWith('application/json'))return reply(res,415,{message:'Format tidak didukung.'});
        const payload=await readJson(req);return reply(res,201,await projects.create(user.id,payload));
      }
      const asset=pathname.match(assetPath);
      if(req.method==='PUT'&&asset)return reply(res,200,await projects.upload(user.id,asset[1],asset[2],req));
      const project=pathname.match(projectPath);
      if(req.method==='GET'&&project)return reply(res,200,projects.ready(user.id,project[1]));
      if(req.method==='POST'&&pathname==='/bangalimin/api/gpu/jobs'){
        if(!String(req.headers['content-type']||'').toLowerCase().startsWith('application/json'))return reply(res,415,{message:'Format tidak didukung.'});
        const payload=await readJson(req),id=payload?.projectId;
        if(typeof id!=='string'||!new RegExp(`^${uuid}$`).test(id))return reply(res,400,{message:'Proyek tidak valid.'});
        const draft=projects.get(user.id,id);
        if(!projects.ready(user.id,id).ready)return reply(res,409,{message:'Berkas proyek belum lengkap.'});
        const durationSeconds=Math.ceil(draft.project.duration),limits=await getLimits();
        const trustedQuote=await quote({durationSeconds,limits});
        const job=jobs.enqueue({owner:user.id,license:user,period:new Date(now()).toISOString().slice(0,7),projectId:id,durationSeconds,limits,quote:trustedQuote});
        schedule();
        return reply(res,202,job);
      }
      if(req.method==='GET'&&pathname==='/bangalimin/api/gpu/jobs/latest')return reply(res,200,{job:jobs.latest(user.id)});
      const result=pathname.match(resultPath);
      if(req.method==='GET'&&result&&output){
        const file=await output.openRead(user.id,result[1]);
        res.writeHead(200,{'content-type':'video/mp4','content-disposition':'attachment; filename="studio-bangalimin.mp4"','content-length':file.size,'cache-control':'no-store','x-content-type-options':'nosniff'});
        await pipeline(file.stream,res);return;
      }
      const job=pathname.match(jobPath);
      if(req.method==='GET'&&job)return reply(res,200,jobs.get(user.id,job[1]));
      return reply(res,404,{message:'Tidak ditemukan.'});
    }catch(error){const message=typeof error?.message==='string'&&error.message.startsWith('Proyek belum didukung untuk GPU:')?error.message:'Permintaan tidak dapat diproses. Periksa proyek dan coba lagi.';return reply(res,400,{message})}
  };
}
