import {loopRenderPlan} from './loop-render-plan.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const token=/^[A-Za-z0-9_-]{43}$/;
const transfer='https://studio.bangalimin.com/bangalimin/api/gpu-transfer';
const quote=s=>`'${s.replaceAll("'", "'\\''")}'`;
export function makeLoopRenderScript({jobId,assets,resultToken,loop}){
  if(!uuid.test(jobId||'')||!token.test(resultToken||'')||!Array.isArray(assets))throw Error('Data loop tidak valid.');
  const plan=loopRenderPlan(loop),names=new Set([loop.visual,...(loop.audio?[loop.audio]:[])]);
  if(assets.length!==names.size||assets.some(x=>!x||!names.delete(x.file)||!token.test(x.token||''))||names.size)throw Error('Berkas loop tidak valid.');
  const work=`/tmp/studio-jobs/${jobId}`;
  const lines=['#!/bin/bash','set -euo pipefail',`work=${quote(work)}`,'mkdir -p /tmp/studio-jobs','mkdir "$work"','mkdir "$work/media"','cleanup() {'];
  for(const a of assets)lines.push(`  rm -f -- "$work/media/${a.file}"`);
  lines.push('  rm -f -- "$work/out.mp4"','  rmdir -- "$work/media" "$work" 2>/dev/null || true','}','trap cleanup EXIT','cd "$work"');
  for(const a of assets)lines.push(`curl -fsS --max-time 120 -H 'Authorization: Bearer ${a.token}' '${transfer}' -o 'media/${a.file}'`);
  lines.push(`ffmpeg ${plan.args.map(quote).join(' ')}`,`curl -fsS --max-time 300 -X PUT -H 'Authorization: Bearer ${resultToken}' -H 'Content-Type: video/mp4' --data-binary @out.mp4 '${transfer}' -o /dev/null`,'echo RENDER_UPLOADED');
  return lines.join('\n')+'\n';
}
