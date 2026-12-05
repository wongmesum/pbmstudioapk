const jobPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const filePattern=/^(?:audio-[0-9]{1,3}\.(?:mp3|wav|m4a|aac|ogg|opus|flac|webm)|image-[0-9]{1,3}\.(?:png|jpg|jpeg|webp))$/;
const transfer='https://studio.bangalimin.com/bangalimin/api/gpu-transfer';

// The script is generated entirely from controlled identifiers. Never interpolate
// user filenames, arbitrary URLs, TSX, shell fragments, or unvalidated settings.
export function makeNvidiaRenderScript({jobId,assets,indexToken,resultToken}) {
  if(typeof jobId!=='string'||!jobPattern.test(jobId)||!tokenPattern.test(indexToken||'')||!tokenPattern.test(resultToken||'')||!Array.isArray(assets)||assets.length<1||assets.length>30)throw Error('Data transfer tidak valid.');
  const names=new Set();
  for(const asset of assets){if(!asset||!filePattern.test(asset.file||'')||!tokenPattern.test(asset.token||'')||names.has(asset.file))throw Error('Berkas transfer tidak valid.');names.add(asset.file)}
  // /tmp belongs to the disposable GPU box; unlike /workspace it does not
  // persist after the box stops, including after unexpected termination.
  const work=`/tmp/studio-jobs/${jobId}`;
  const lines=['#!/bin/bash','set -euo pipefail',`work='${work}'`,'mkdir -p /tmp/studio-jobs','mkdir "$work"','mkdir "$work/media"','cleanup() {'];
  for(const asset of assets)lines.push(`  rm -f -- "$work/media/${asset.file}"`);
  lines.push('  rm -f -- "$work/index.tsx" "$work/out.mp4"','  rmdir -- "$work/media" "$work" 2>/dev/null || true','}','trap cleanup EXIT','cd "$work"');
  lines.push(`curl -fsS --max-time 120 -H 'Authorization: Bearer ${indexToken}' '${transfer}' -o index.tsx`);
  for(const asset of assets)lines.push(`curl -fsS --max-time 120 -H 'Authorization: Bearer ${asset.token}' '${transfer}' -o 'media/${asset.file}'`);
  lines.push('test -n "${HIGGSEDIT_NEXT_CHROME:-}"','test -x "$HIGGSEDIT_NEXT_CHROME"','higgsedit check .','higgsedit render . --encoder webcodecs -o out.mp4',`curl -fsS --max-time 300 -X PUT -H 'Authorization: Bearer ${resultToken}' -H 'Content-Type: video/mp4' --data-binary @out.mp4 '${transfer}' -o /dev/null`,'echo RENDER_UPLOADED');
  return lines.join('\n')+'\n';
}
