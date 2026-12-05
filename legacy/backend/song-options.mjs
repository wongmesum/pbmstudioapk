export function songOptions(input,provider,instrumental){
  const {vokal,hindari,kekuatan_gaya,keunikan,kekuatan_audio}=input;
  if(vokal!==undefined&&!['pria','wanita'].includes(vokal))throw Error('Pilihan vokal tidak valid');
  if(instrumental&&vokal!==undefined)throw Error('Pilihan vokal tidak tersedia untuk instrumental');
  if(hindari!==undefined&&(typeof hindari!=='string'||hindari.length>200))throw Error('Gaya yang dihindari maksimal 200 karakter');
  for(const [name,value] of Object.entries({kekuatan_gaya,keunikan,kekuatan_audio}))if(value!==undefined&&(typeof value!=='number'||!Number.isFinite(value)||value<0||value>1||Math.abs(Math.round(value*100)-value*100)>1e-7))throw Error(name+' harus antara 0 dan 1, maksimal dua desimal');
  if(kekuatan_audio!==undefined&&instrumental)throw Error('Kekuatan audio tidak tersedia untuk pilihan ini');
  return {vokal,hindari:hindari?.trim()||undefined,kekuatan_gaya,keunikan,kekuatan_audio};
}
export function providerOptions(provider,o){
  const entries=provider==='sunoapi'?[['vocalGender',o.vokal==='pria'?'m':o.vokal==='wanita'?'f':undefined],['negativeTags',o.hindari],['styleWeight',o.kekuatan_gaya],['weirdnessConstraint',o.keunikan],['audioWeight',o.kekuatan_audio]]:[['vocal_gender',o.vokal==='pria'?'m':o.vokal==='wanita'?'f':undefined],['negative_tags',o.hindari],['style_weight',o.kekuatan_gaya],['weirdness_constraint',o.keunikan],['audio_weight',o.kekuatan_audio]];
  return Object.fromEntries(entries.filter(([,v])=>v!==undefined));
}
