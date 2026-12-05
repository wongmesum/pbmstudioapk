const BASE = '/bangalimin/api/higgsfield';
const ADMIN = '/bangalimin/admin';
const ORIGIN = 'https://studio.bangalimin.com';

// `isAdmin` and `sessionToken` must use the server's authenticated admin
// session, never request parameters. This adapter is not mounted on the site.
export function createAdminHttp({ connection, isAdmin, sessionToken, probeGpu = null, getGpuPolicy = null, allowedOrigin = ORIGIN }) {
  if (![isAdmin, sessionToken].every(x => typeof x === 'function') || !connection) throw new TypeError('Missing HTTP dependencies');
  const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' };
  const json = (res, status, value) => { res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
  const redirect = (res, state) => { res.writeHead(303, { ...headers, location: `${ADMIN}?higgsfield=${state}` }); res.end(); };
  return async function handle(req, res) {
    const url = new URL(req.url, ORIGIN), pathname = url.pathname;
    if (!pathname.startsWith(BASE + '/')) return false;
    if (pathname === `${BASE}/client-metadata.json` && req.method === 'GET') { json(res, 200, connection.metadata()); return true; }
    if (!isAdmin(req)) { json(res, 401, { error: 'Sesi admin diperlukan.' }); return true; }
    if (pathname === `${BASE}/render-policy` && req.method === 'GET' && getGpuPolicy) { try { json(res, 200, await getGpuPolicy()); } catch { json(res, 503, {error:'Pengaturan GPU belum dapat dibaca.'}); } return true; }
    if (pathname === `${BASE}/status` && req.method === 'GET') { json(res, 200, await connection.status()); return true; }
    if (pathname === `${BASE}/gpu-capabilities` && req.method === 'GET' && probeGpu) {
      try { json(res, 200, await probeGpu()); } catch { json(res, 503, {error:'Koneksi GPU belum dapat diperiksa. Periksa atau hubungkan ulang akun Higgsfield.'}); }
      return true;
    }
    if (pathname === `${BASE}/oauth/callback` && req.method === 'GET') {
      try {
        await connection.finish(sessionToken(req), { state: url.searchParams.get('state'), code: url.searchParams.get('code'), issuer: url.searchParams.get('iss') });
        redirect(res, 'saved');
      } catch { redirect(res, 'failed'); }
      return true;
    }
    if (req.method !== 'POST') { json(res, 405, { error: 'Metode tidak didukung.' }); return true; }
    if (req.headers.origin !== allowedOrigin || !String(req.headers['content-type'] || '').startsWith('application/json')) { json(res, 403, { error: 'Asal permintaan tidak valid.' }); return true; }
    if (pathname === `${BASE}/start`) {
      try { json(res, 200, { authorizationUrl: await connection.begin(sessionToken(req)) }); }
      catch { json(res, 503, { error: 'Layanan Higgsfield belum dapat dihubungi.' }); }
      return true;
    }
    if (pathname === `${BASE}/disconnect`) { await connection.disconnect(); json(res, 200, { saved: false }); return true; }
    json(res, 404, { error: 'Tidak ditemukan.' }); return true;
  };
}
