// Initial, deliberately narrow compatibility layer. Never forward user-supplied
// source code to a GPU worker; generate only known Higgsedit elements.
const validNumber=(value,min,max)=>typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max;
const unsupported=message=>{throw new Error(`Proyek belum didukung untuk GPU: ${message}`)};
const list=value=>Array.isArray(value)?value:[];
const allowedClipKeys=new Set(['id','laneId','name','src','kind','start','end','trim','sourceDuration','x','y','w','h','rotation','opacity','fit','volume','tagsRead']);
const allowedSceneKeys=new Set(['width','height','bgColor','bgSrc','bgKind','bgFit','bgChroma','bgZoom','bgX','bgY','bgW','bgH','bgRotation','bgDim','bgPulse','bgPulseOn','vis','spectra','fx','videoFx','playlistEffect','playlistEffects','timing','cuts','trackState','pulse','overlays','lanes','clips','lyrics','lyricTracks','caption']);

export function convertSimpleAudioProject({scene,mainAudio=null,duration,fps=30,assetPaths}) {
  if(!scene||typeof scene!=='object'||!assetPaths||typeof assetPaths!=='object') unsupported('data proyek tidak lengkap');
  if(Object.keys(scene).some(key=>!allowedSceneKeys.has(key))) unsupported('ada pengaturan editor yang belum dapat diperiksa');
  if(!validNumber(scene.width,2,3840)||!Number.isInteger(scene.width)||scene.width%2||!validNumber(scene.height,2,2160)||!Number.isInteger(scene.height)||scene.height%2||!validNumber(duration,0.1,3600)||![24,25,30,50,60].includes(fps)) unsupported('ukuran, durasi, atau frame rate tidak valid');
  if(typeof scene.bgColor!=='string'||!/^#[0-9a-f]{6}$/i.test(scene.bgColor)) unsupported('warna latar');
  if(!validNumber(scene.bgDim??0,0,1)) unsupported('tingkat redup latar');
  if(scene.bgPulse || scene.bgPulseOn || scene.bgChroma?.enabled) unsupported('efek latar');
  if(scene.bgSrc && (scene.bgKind!=='image'||!['contain','cover'].includes(scene.bgFit)|| (scene.bgZoom??1)!==1 || (scene.bgX??.5)!==.5 || (scene.bgY??.5)!==.5 || (scene.bgW??1)!==1 || (scene.bgH??1)!==1 || (scene.bgRotation??0)!==0)) unsupported('jenis atau posisi latar');
  if(scene.bgSrc && scene.timing?.bg && (scene.timing.bg.start!==0 || scene.timing.bg.end!==3600 || (scene.timing.bg.trim??0)!==0)) unsupported('waktu latar');
  if(scene.vis?.mode && scene.vis.mode!=='off') unsupported('visualisasi audio');
  if(scene.fx?.kind && scene.fx.kind!=='none') unsupported('efek partikel');
  if(scene.videoFx?.kind && scene.videoFx.kind!=='off') unsupported('efek video');
  if(scene.playlistEffect?.kind && scene.playlistEffect.kind!=='off') unsupported('pemutar lagu');
  if(['spectra','playlistEffects','overlays','lyrics','lyricTracks','clips','lanes'].some(key=>scene[key]!==undefined&&!Array.isArray(scene[key]))) unsupported('format jalur tidak dikenal');
  if(['spectra','playlistEffects','overlays','lyrics','lyricTracks'].some(key=>list(scene[key]).length)) unsupported('visualisasi, overlay, atau lirik');
  if(scene.caption?.text||scene.caption?.sub) unsupported('teks dan lirik');
  if(scene.timing?.audio && (scene.timing.audio.start!==0 || !validNumber(scene.timing.audio.end,0,86400) || scene.timing.audio.end+0.01<duration || (scene.timing.audio.trim??0)!==0)) unsupported('waktu jalur audio utama');
  if(Object.keys(scene.trackState||{}).length||Object.values(scene.cuts||{}).some(x=>!Array.isArray(x)||x.length)) unsupported('pengaturan atau potongan jalur');
  const clips=list(scene.clips);
  if(clips.some(x=>x.kind!=='audio')) unsupported('klip gambar atau video');
  if(list(scene.lanes).some(x=>x.hidden||x.muted||x.solo)) unsupported('pengaturan jalur');
  const sources=[];
  for(const clip of clips){
    if(Object.keys(clip).some(k=>!allowedClipKeys.has(k))) unsupported('pengaturan klip audio');
    if(!validNumber(clip.start,0,duration)||!validNumber(clip.end,0.001,duration)||clip.end<=clip.start||!validNumber(clip.trim??0,0,86400)||!validNumber(clip.volume??1,0,1)) unsupported('waktu atau volume audio');
    sources.push({src:clip.src,start:clip.start,end:clip.end,trim:clip.trim??0,volume:clip.volume??1});
  }
  if(mainAudio && !sources.length) sources.push({src:mainAudio,start:0,end:duration,trim:0,volume:1});
  else if(mainAudio && !sources.some(x=>x.src===mainAudio)) unsupported('audio utama dan audio jalur berbeda');
  if(!sources.length) unsupported('tidak ada audio');
  const media=[],elements=[];
  if(scene.bgSrc){
    const p=assetPaths[scene.bgSrc];
    if(typeof p!=='string'||!/^media\/image-[0-9]+\.(png|jpg|jpeg|webp)$/i.test(p))unsupported('gambar latar belum disiapkan');
    media.push(p);
    elements.push(`    <image id="background" src={${JSON.stringify('./'+p)}} width={${scene.width}} height={${scene.height}} end={${duration}} fit={${JSON.stringify(scene.bgFit)}} />`);
    if((scene.bgDim??0)>0)elements.push(`    <rect id="background-dim" width={${scene.width}} height={${scene.height}} end={${duration}} fill="#030712" opacity={${scene.bgDim}} />`);
  }
  elements.push(...sources.map((audio,index)=>{
    const p=assetPaths[audio.src];
    if(typeof p!=='string'||!/^media\/audio-[0-9]+\.(mp3|wav|m4a|aac|ogg|opus|flac|webm)$/i.test(p)) unsupported('berkas audio belum disiapkan');
    if(!media.includes(p))media.push(p);
    return `    <audio id="audio-${index+1}" src={${JSON.stringify('./'+p)}} start={${audio.start}} end={${audio.end}} sourceIn={${audio.trim}} volume={${audio.volume}} />`;
  }));
  const alpha=scene.bgDim??0,base=scene.bgColor.slice(1).match(/../g).map(x=>parseInt(x,16));
  const fill=scene.bgSrc?scene.bgColor:'#'+base.map((v,i)=>Math.round(v*(1-alpha)+[3,7,18][i]*alpha).toString(16).padStart(2,'0')).join('');
  const indexTsx=`export default function Project() {\n  return (\n    <stage id="stage">\n      <scene id="scene" width={${scene.width}} height={${scene.height}} fps={${fps}} fill={${JSON.stringify(fill)}}>\n${elements.join('\n')}\n      </scene>\n    </stage>\n  );\n}\n`;
  return {indexTsx,media,width:scene.width,height:scene.height,fps,frames:Math.ceil(duration*fps),duration};
}
