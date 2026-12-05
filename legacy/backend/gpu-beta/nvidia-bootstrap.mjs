const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const encode=s=>Buffer.from(s,'utf8').toString('base64');
const probe=`import {chromium} from 'playwright-core';
const browser=await chromium.launch({headless:true,executablePath:process.env.HIGGSEDIT_NEXT_CHROME,args:['--use-angle=metal','--enable-gpu']});
try{const page=await browser.newPage();const ok=await page.evaluate(()=>{const gl=document.createElement('canvas').getContext('webgl2')||document.createElement('canvas').getContext('webgl');const ext=gl?.getExtension('WEBGL_debug_renderer_info');return !!ext&&String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)).includes('NVIDIA')});if(!ok)process.exitCode=2}finally{await browser.close()}`;

// Pinned dependencies and GPU flags were verified on Higgsfield's desktop L40S.
// Nothing from an end user may be passed into this setup as shell code.
export function makeNvidiaBootstrap({jobId,worker}) {
  if(!uuid.test(jobId||'')||typeof worker!=='string'||worker.length>20000||!worker.startsWith('#!/bin/bash\nset -euo pipefail\n'))throw Error('Bootstrap GPU tidak valid.');
  const root=`/tmp/studio-runtime-${jobId}`;
  const chrome=`${root}/chrome/chrome-headless-shell-linux64/chrome-headless-shell`;
  const wrapper=`#!/bin/bash\nargs=()\nfor arg in "$@"; do [ "$arg" = "--use-angle=metal" ] || args+=("$arg"); done\nexec '${chrome}' "\${args[@]}" --use-gl=angle --use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist --disable-software-rasterizer\n`;
  return [
    '#!/bin/bash','set -euo pipefail',`root='${root}'`,'mkdir "$root"','cd "$root"','export DEBIAN_FRONTEND=noninteractive',
    'apt-get update -qq',
    'apt-get install -y -qq ffmpeg xz-utils libnss3 libnspr4 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcups2t64 libdbus-1-3 libdrm2 libgbm1 libgtk-3-0t64 libasound2t64 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 >/dev/null 2>&1',
    'curl -fsSL --max-time 60 https://nodejs.org/dist/v22.16.0/node-v22.16.0-linux-x64.tar.xz -o node.tar.xz',
    'tar -xJf node.tar.xz','export PATH="$root/node-v22.16.0-linux-x64/bin:$PATH"',
    'npm install --no-audit --no-fund @higgsfield/higgsedit@1.0.1 >/dev/null',
    'mkdir chrome','curl -fsSL --max-time 90 https://storage.googleapis.com/chrome-for-testing-public/151.0.7922.71/linux64/chrome-headless-shell-linux64.zip -o chrome.zip',
    'python3 -m zipfile -e chrome.zip chrome','chmod 700 chrome/chrome-headless-shell-linux64/chrome-headless-shell',
    `printf %s '${encode(wrapper)}' | base64 -d > chrome-nvidia`,'chmod 700 chrome-nvidia','export HIGGSEDIT_NEXT_CHROME="$root/chrome-nvidia"',
    `printf %s '${encode(probe)}' | base64 -d > probe.mjs`,'node probe.mjs',
    `printf %s '${encode(worker)}' | base64 -d > worker.sh`,'chmod 700 worker.sh','export PATH="$root/node_modules/.bin:$PATH"','bash worker.sh'
  ].join('\n')+'\n';
}
