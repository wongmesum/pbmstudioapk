// Explicit, fixed Studio operations; these handlers never accept arbitrary URLs.
export function createFeatureHandlers({port,readJson,json,sunoInfo,origin='https://studio.bangalimin.com',fetchImpl=fetch}){
  async function quran(req,res){
    const input=await readJson(req),n=input.nomor,kind=input.kind;let source;
    if(kind==='daftar_surat')source='surah';
    else if(kind==='daftar_qari')source='edition/format/audio';
    else if(kind==='baca_surat'&&Number.isInteger(n)&&n>=1&&n<=114&&['quran-uthmani','id.indonesian'].includes(input.edisi))source=`surah/${n}/${input.edisi}`;
    else if(kind==='audio_surat'&&Number.isInteger(n)&&n>=1&&n<=114&&/^ar\.[a-z0-9]{1,48}$/.test(input.qari||''))source=`surah/${n}/${input.qari}`;
    else return json(res,400,{message:'Permintaan Murotal tidak valid.'});
    try{
      const endpoint=new URL('/api/public/quran',`http://127.0.0.1:${port}`);endpoint.searchParams.set('path',source);
      const response=await fetchImpl(endpoint,{signal:AbortSignal.timeout(25000),redirect:'error'});if(!response.ok)return json(res,502,{message:'Sumber Murotal tidak tersedia.'});
      const raw=await response.text();if(raw.length>4*1024*1024)throw Error('oversize');const data=JSON.parse(raw).data;
      if(kind==='daftar_surat'){if(!Array.isArray(data)||data.length!==114)throw Error('invalid list');return json(res,200,{surat:data.map(x=>({nomor:x.number,nama:x.name,namaLatin:x.englishName,arti:x.englishNameTranslation,jumlahAyat:x.numberOfAyahs}))})}
      if(kind==='daftar_qari'){if(!Array.isArray(data))throw Error('invalid editions');return json(res,200,{qari:data.filter(x=>x.language==='ar'&&/^ar\.[a-z0-9]{1,48}$/.test(x.identifier||'')).map(x=>({kode:x.identifier,nama:x.englishName,namaArab:x.name}))})}
      if(!data||!Array.isArray(data.ayahs)||data.number!==n)throw Error('invalid surah');
      if(kind==='baca_surat')return json(res,200,{nomor:data.number,nama:data.englishName,edisi:input.edisi,ayat:data.ayahs.map(a=>({nomor:a.numberInSurah,teks:a.text}))});
      const ayat=data.ayahs.map(a=>{let u;try{u=new URL(a.audio)}catch{return null}if(u.protocol!=='https:'||u.hostname!=='cdn.islamic.network'||u.username||u.password||u.port)return null;return {nomor:a.numberInSurah,audio:u.href}});
      if(ayat.some(a=>!a))throw Error('invalid audio');return json(res,200,{nomor:data.number,nama:data.englishName,qari:input.qari,ayat});
    }catch{return json(res,502,{message:'Gagal membaca sumber Murotal. Coba lagi.'})}
  }
  async function suno(req,res){
    const input=await readJson(req),match=typeof input.url==='string'&&input.url.match(/^https:\/\/(?:www\.)?suno\.com\/song\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\/?$/i);if(!match)return json(res,400,{message:'Tautan lagu Suno tidak valid.'});
    try{const data=await sunoInfo(match[1].toLowerCase());return json(res,200,{id:data.id,judul:data.title,artis:data.artist,durasi:Number.isFinite(data.duration)&&data.duration>0?data.duration:null,sampul:data.imageUrl,url:`https://suno.com/song/${data.id}`})}catch{return json(res,502,{message:'Lagu Suno tidak tersedia atau tidak dapat diakses.'})}
  }
  async function sunoDownload(req,res){
    const input=await readJson(req),match=typeof input.url==='string'&&input.url.match(/^https:\/\/(?:www\.)?suno\.com\/song\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\/?$/i);if(!match)return json(res,400,{message:'Tautan lagu Suno tidak valid.'});
    try{const id=match[1].toLowerCase(),target=new URL('/api/public/suno-media',`http://127.0.0.1:${port}`);target.searchParams.set('id',id);target.searchParams.set('kind','audio');const response=await fetchImpl(target,{headers:{range:'bytes=0-0'},redirect:'error',signal:AbortSignal.timeout(30000)});const type=response.headers.get('content-type')||'';if(response.body)await response.body.cancel();if(!response.ok||!type.startsWith('audio/'))return json(res,502,{message:'Audio lagu tidak tersedia atau tidak bisa diakses.'});const link=new URL('/bangpay/api/public/suno-media',origin);link.searchParams.set('id',id);link.searchParams.set('kind','audio');return json(res,200,{url:link.href,tipe:type,catatan:'Ketersediaan audio mengikuti Suno dan dapat berubah.'})}catch{return json(res,502,{message:'Gagal memeriksa audio Suno. Coba lagi.'})}
  }
  return {'/api/mcp/quran':quran,'/api/mcp/suno-info':suno,'/api/mcp/suno-download':sunoDownload};
}
