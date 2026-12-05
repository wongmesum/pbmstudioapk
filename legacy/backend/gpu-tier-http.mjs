import {parseTier,effectiveTier} from './gpu-license-tiers.mjs';

export function createTierHttp({isAdmin,getLicenses,save,readJson,json,allowedOrigin='https://studio.bangalimin.com'}) {
  return async function tierHttp(req,res) {
    if (!isAdmin(req)) return json(res,401,{error:'Sesi admin diperlukan.'});
    if (req.method!=='POST') return json(res,405,{error:'Metode tidak didukung.'});
    if (req.headers.origin!==allowedOrigin || !String(req.headers['content-type']||'').toLowerCase().startsWith('application/json')) return json(res,403,{error:'Asal permintaan tidak valid.'});
    const body=await readJson(req);
    const row=getLicenses().find(x=>x.id===body?.id);
    if (!row) return json(res,404,{error:'Lisensi tidak ditemukan.'});
    let tier;
    try {tier=parseTier(body.tier)} catch {return json(res,400,{error:'Paket lisensi tidak valid.'})}
    const previous=row.tier;
    row.tier=tier;
    try {await save()} catch {if(previous===undefined) delete row.tier; else row.tier=previous; return json(res,500,{error:'Paket belum tersimpan.'})}
    return json(res,200,{ok:true,tier:effectiveTier(row)});
  };
}
