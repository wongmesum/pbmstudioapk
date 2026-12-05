// Muka publik: menyajikan site/ dan meneruskan API ke backend loopback.
//
// Ini padanan mandiri dari `serve` di cell.lisp, supaya salinan ini bisa
// berjalan di VPS tanpa image nodecode: satu proses di depan, satu di
// belakang. Aturannya sama persis:
//
//   /api/, /_serverFn/, /sb/  -> backend
//   /bangpay/...              -> berkas di site/ (SPA: yang tak ada jatuh ke index.html)
//   /assets/ /wasm/ /__l5e/ /~api/ /favicon.png /~flock.js  -> berkas di site/ juga
//   /__l5e/trackevents        -> 204
//   /, /bangpay               -> 302 /bangpay/
//
// Jalankan: BPM_PORT=8791 BPM_FRONT_PORT=8080 node serve.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(process.env.BPM_SITE || path.join(HERE, 'site'));
const PORT = Number(process.env.BPM_FRONT_PORT || 8080);
const HOST = process.env.BPM_FRONT_HOST || '127.0.0.1';
const UP = { host: '127.0.0.1', port: Number(process.env.BPM_PORT || 8791) };

const KE_BACKEND = ['/api/', '/_serverFn/', '/sb/'];
const AKAR = ['/assets/', '/wasm/', '/__l5e/', '/~api/'];
const DITERUSKAN = new Set([
  'accept', 'content-type', 'cookie', 'authorization', 'origin', 'x-api-key',
  'x-real-ip',
  'x-device-id', 'x-hardware-id', 'x-device-lock', 'x-device-model',
  'x-legacy-hardware-id', 'x-alt-ids', 'x-provider-key', 'x-provider-keys',
  'x-gemini-key', 'content-length', 'content-range', 'range', 'user-agent',
  'mcp-protocol-version', 'mcp-session-id', 'last-event-id',
]);
const DIJAWAB = new Set([
  'content-type', 'content-disposition', 'x-voice-id', 'x-audio-ext', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'set-cookie',
  'location', 'www-authenticate', 'content-security-policy', 'referrer-policy', 'x-content-type-options', 'allow', 'mcp-session-id',
]);
const TIPE = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8', map: 'application/json; charset=utf-8',
  wasm: 'application/wasm', onnx: 'application/octet-stream',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
  webmanifest: 'application/manifest+json', css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  ico: 'image/x-icon', mp3: 'audio/mpeg', wav: 'audio/wav',
  txt: 'text/plain; charset=utf-8', js_: 'text/javascript; charset=utf-8',
};

// Halaman membawa CSP dan kawan-kawannya; berkas lain cukup tipenya.
const KEPALA = {
  'cache-control': 'no-cache',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'self'; connect-src 'self'; img-src 'self' https: data: blob:; " +
    "media-src 'self' blob: data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src 'self' data: https://fonts.gstatic.com; " +
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; " +
    "worker-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'",
};

const tipe = (p) => TIPE[path.extname(p).slice(1).toLowerCase()] || 'application/octet-stream';

/** Berkas di SITE yang PATH sebut, bila ada dan tetap di dalam. */
function berkas(urlPath) {
  let rel = urlPath.replace(/^\/(?:bangpay|bangalimin)(?=\/|$)/, '');
  const qrRoot='/__l5e/assets-v1/6dcc2094-1662-464f-a01c-bf6ee88b202c/';
  if (rel===qrRoot+'qris-bangalimin.jpg') rel=qrRoot+'qris-bangalimin.png';
  let bersih;
  try {
    bersih = path.posix.normalize(decodeURIComponent(rel));
  } catch {
    bersih = path.posix.normalize(rel);
  }
  const calon = path.join(SITE, bersih);
  if (!calon.startsWith(SITE)) return null;
  const coba = (p) => {
    try {
      return fs.statSync(p).isFile() ? p : null;
    } catch {
      return null;
    }
  };
  return coba(calon) || coba(path.join(calon, 'index.html')) || null;
}

function kirim(req, res, file) {
  const t = tipe(file);
  const kepala = { 'content-type': t };
  if (/\.(?:m?js|css)$/.test(file)) kepala['cache-control'] = 'no-cache';
  if (t.startsWith('text/html')) Object.assign(kepala, KEPALA);
  const kecil = (req.headers.range || '').match(/^bytes=(\d*)-(\d*)$/);
  let mulai = 0;
  let akhir = fs.statSync(file).size - 1;
  let status = 200;
  if (kecil) {
    if (kecil[1] !== '') mulai = Number(kecil[1]);
    if (kecil[2] !== '') akhir = Number(kecil[2]);
    if (mulai > akhir || mulai >= fs.statSync(file).size) {
      res.writeHead(416, { 'content-range': `bytes */${fs.statSync(file).size}` });
      return res.end();
    }
    status = 206;
    kepala['content-range'] = `bytes ${mulai}-${akhir}/${fs.statSync(file).size}`;
  }
  kepala['content-length'] = akhir - mulai + 1;
  res.writeHead(status, kepala);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file, { start: mulai, end: akhir }).pipe(res);
}

function teruskan(req, res, urlPath, cari) {
  const kepala = {};
  for (const [k, v] of Object.entries(req.headers)) if (DITERUSKAN.has(k)) kepala[k] = v;
  const up = http.request(
    { host: UP.host, port: UP.port, method: req.method, path: urlPath + (cari ? '?' + cari : ''), headers: kepala },
    (r) => {
      const jawab = {};
      for (const [k, v] of Object.entries(r.headers)) if (DIJAWAB.has(k)) jawab[k] = v;
      res.writeHead(r.statusCode, jawab);
      r.pipe(res);
    },
  );
  up.on('error', (e) => {
    if (res.headersSent) return res.end();
    res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: { code: 'backend_down', message: String(e.message) } }));
  });
  req.pipe(up);
}

const server = http.createServer((req, res) => {
  const [urlPath, cari] = req.url.split('?');
  // Muka menyajikan di bawah /bangpay/, jadi jalur backend pun berprefiks itu:
  // /bangpay/api/... . Yang dicocokkan prefiks-relatifnya, bukan URL penuh.
  const rel = urlPath.replace(/^\/(?:bangpay|bangalimin)(?=\/|$)/, '');
  const keBelakang = KE_BACKEND.some((p) => rel.startsWith(p));
  const cookieParts=String(req.headers.cookie||'').split(';').map(x=>x.trim());
  if(urlPath==='/bangpay/_migrate-session'){
    const u=new URL(req.url,'http://localhost');let next=u.searchParams.get('next')||'/bangalimin/';
    if(!next.startsWith('/bangalimin/') || /[\r\n]/.test(next)) next='/bangalimin/';
    const saved=cookieParts.find(x=>/^studio_license=[a-f0-9]{64}$/.test(x));
    const cookies=['studio_path_migrated=1; Path=/; Secure; SameSite=Lax; Max-Age=31536000'];
    if(saved){cookies.push(saved+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=157680000');cookies.push('studio_license=; Path=/bangpay; HttpOnly; Secure; SameSite=Lax; Max-Age=0')}
    res.writeHead(302,{'location':next,'set-cookie':cookies,'cache-control':'no-store'});return res.end();
  }
  const appPage=urlPath.startsWith('/bangalimin/') && !keBelakang && !['/assets/', '/wasm/', '/__l5e/', '/~api/'].some(p=>rel.startsWith(p));
  if(appPage && !cookieParts.includes('studio_path_migrated=1')){const next=urlPath+(cari?'?'+cari:'');res.writeHead(302,{location:'/bangpay/_migrate-session?next='+encodeURIComponent(next),'cache-control':'no-store'});return res.end()}

  if (urlPath === '/' || urlPath === '/bangpay' || urlPath === '/bangalimin') {
    res.writeHead(302, { location: '/bangalimin/' }); return res.end();
  }
  if (urlPath.startsWith('/bangpay/') && !keBelakang && !['/assets/', '/wasm/', '/__l5e/', '/~api/'].some(p=>rel.startsWith(p))) {
    res.writeHead(302,{location:'/bangalimin'+rel+(cari?'?'+cari:'')}); return res.end();
  }
  if (urlPath === '/favicon.ico') {
    const f = berkas('/favicon.png');
    if (f) return kirim(req, res, f);
  }
  if (urlPath === '/~flock.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' });
    return res.end('');
  }
  if (urlPath === '/__l5e/trackevents') {
    res.writeHead(204, { 'cache-control': 'no-store' });
    return res.end();
  }
  if (!keBelakang) {
    const f = berkas(urlPath);
    if (f) return kirim(req, res, f);
    if (['/assets/', '/wasm/', '/__l5e/'].some((prefix) => rel.startsWith(prefix))) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      return res.end('Berkas tidak ditemukan');
    }
    if (urlPath.startsWith('/bangpay/') || urlPath.startsWith('/bangalimin/')) {
      const spa = berkas('/bangpay/');
      if (spa) return kirim(req, res, spa);
    }
    if (AKAR.some((p) => urlPath.startsWith(p))) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('tidak ada');
    }
  }
  teruskan(req, res, urlPath, cari);
});

// Unggahan audio bisa lama; backend sendiri menunggu sampai 15 menit.
server.requestTimeout = 20 * 60 * 1000;
server.headersTimeout = 60 * 1000;

server.listen(PORT, HOST, () => {
  console.log(`muka di http://${HOST}:${PORT}/bangpay/  -> backend ${UP.host}:${UP.port}`);
});
