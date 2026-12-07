import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';

const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
const MAX_TIMEOUT = 45_000;
const USER_AGENT = 'Studio-Bangalimin/1.0';

export class DownloadError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function publicAddress(ip) {
  if (net.isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split('.').map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

export function parseAllowedHosts(value = process.env.BPM_SONG_DOWNLOAD_HOSTS || '') {
  return new Set(
    String(value)
      .split(',')
      .map((host) => host.trim().toLowerCase())
      .filter((host) => /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) && !host.includes('..')),
  );
}

export function validateDownloadTarget(raw, hosts) {
  if (typeof raw !== 'string' || raw.length > 4096) throw new DownloadError(400, 'Alamat media tidak valid.');
  let target;
  try {
    target = new URL(raw);
  } catch {
    throw new DownloadError(400, 'Alamat media tidak valid.');
  }
  if (
    target.protocol !== 'https:' ||
    target.username ||
    target.password ||
    target.port ||
    target.hash ||
    !hosts.has(target.hostname.toLowerCase())
  ) {
    throw new DownloadError(403, 'Host media belum diizinkan oleh server.');
  }
  return target;
}

async function resolvePublic(host, resolve) {
  let timer;
  try {
    const addresses = await Promise.race([
      resolve(host, { all: true, family: 4, verbatim: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new DownloadError(504, 'Waktu pencarian alamat media habis.')), MAX_TIMEOUT);
        timer.unref?.();
      }),
    ]);
    if (!Array.isArray(addresses) || !addresses.length || addresses.some((entry) => !publicAddress(entry.address))) {
      throw new DownloadError(403, 'Alamat jaringan media tidak aman.');
    }
    return addresses[0].address;
  } catch (error) {
    if (error instanceof DownloadError) throw error;
    throw new DownloadError(502, 'Alamat media tidak dapat ditemukan.');
  } finally {
    clearTimeout(timer);
  }
}

function contentTypeAllowed(type) {
  return /^(?:audio|video)\//i.test(type) || /^application\/octet-stream(?:;|$)/i.test(type);
}

export async function openPinnedDownload({
  url,
  method = 'GET',
  resolve = dns.lookup,
  request = https.request,
  timeout = MAX_TIMEOUT,
  maxBytes = DEFAULT_MAX_BYTES,
}) {
  const address = await resolvePublic(url.hostname, resolve);
  return new Promise((resolveResult, reject) => {
    let settled = false;
    let requestHandle;
    const timer = setTimeout(() => {
      requestHandle?.destroy();
      finish(new DownloadError(504, 'Sumber media terlalu lama merespons.'));
    }, timeout);
    timer.unref?.();
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? reject(error) : resolveResult(value);
    };
    try {
      requestHandle = request(
        url,
        {
          method,
          family: 4,
          lookup: (_hostname, _options, callback) => callback(null, address, 4),
          headers: { accept: 'audio/*,video/*,application/octet-stream', 'user-agent': USER_AGENT },
        },
        (response) => {
          const status = response.statusCode || 502;
          const type = String(response.headers?.['content-type'] || '');
          const declared = Number(response.headers?.['content-length'] || 0);
          if (status >= 300 && status < 400) {
            response.resume?.();
            finish(new DownloadError(502, 'Pengalihan sumber media ditolak.'));
            return;
          }
          if (status !== 200) {
            response.resume?.();
            finish(new DownloadError(status >= 400 && status < 600 ? status : 502, `Sumber media menolak (${status}).`));
            return;
          }
          if (!contentTypeAllowed(type)) {
            response.resume?.();
            finish(new DownloadError(415, 'Sumber tidak mengembalikan media audio/video.'));
            return;
          }
          if (!Number.isFinite(declared) || declared < 0 || declared > maxBytes) {
            response.resume?.();
            finish(new DownloadError(413, 'Respons media terlalu besar.'));
            return;
          }
          finish(null, { response, type, length: declared || null });
        },
      );
      requestHandle.on('error', () => finish(new DownloadError(502, 'Sumber media tidak dapat dihubungi.')));
      requestHandle.end();
    } catch {
      finish(new DownloadError(502, 'Sumber media tidak dapat dihubungi.'));
    }
  });
}

function safeName(value) {
  return String(value || 'unduhan').replace(/[^\w. -]+/g, '_').slice(0, 120) || 'unduhan';
}

export function createSongDownloadProxy({
  hosts = parseAllowedHosts(),
  resolve = dns.lookup,
  request = https.request,
  timeout = MAX_TIMEOUT,
  maxBytes = Number(process.env.BPM_SONG_DOWNLOAD_MAX_BYTES || DEFAULT_MAX_BYTES),
} = {}) {
  const allowedBytes = Number.isInteger(maxBytes) && maxBytes > 0 && maxBytes <= 100 * 1024 * 1024 ? maxBytes : DEFAULT_MAX_BYTES;
  const allowedHosts = hosts instanceof Set ? hosts : new Set(hosts);
  const rates = new Map();

  return async function songDownloadRoute(req, res, url) {
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405, { allow: 'GET, HEAD' });
      return res.end(JSON.stringify({ message: 'Metode tidak didukung.' }));
    }
    if (!allowedHosts.size) {
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ message: 'Proxy unduhan lagu belum dikonfigurasi.' }));
    }
    const owner = String(req.access?.body?.deviceId || req.access?.body?.hardwareId || 'unknown');
    const now = Date.now();
    const rate = rates.get(owner);
    if (!rate || now - rate.start >= 60_000) rates.set(owner, { start: now, count: 1 });
    else if (rate.count >= 30) {
      res.writeHead(429, { 'content-type': 'application/json; charset=utf-8', 'retry-after': '60' });
      return res.end(JSON.stringify({ message: 'Terlalu banyak unduhan. Tunggu sebentar.' }));
    } else rate.count++;

    let target;
    try {
      target = validateDownloadTarget(url.searchParams.get('url'), allowedHosts);
      const name = safeName(url.searchParams.get('name'));
      const inline = url.searchParams.get('inline') === '1';
      const { response, type, length } = await openPinnedDownload({ target, url: target, method: req.method, resolve, request, timeout, maxBytes: allowedBytes });
      const headers = {
        'content-type': type,
        'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      };
      if (length !== null) headers['content-length'] = String(length);
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        response.resume?.();
        return res.end();
      }
      let bytes = 0;
      response.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > allowedBytes) {
          response.destroy();
          if (!res.headersSent) res.writeHead(413);
          return res.destroy();
        }
        if (!res.destroyed) res.write(chunk);
      });
      response.on('end', () => { if (!res.writableFinished) res.end(); });
      response.on('error', () => { if (!res.destroyed) res.destroy(); });
      res.on('close', () => { if (!res.writableFinished) response.destroy(); });
    } catch (error) {
      if (res.headersSent) return res.destroy();
      const status = error instanceof DownloadError ? error.status : 502;
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ message: error instanceof DownloadError ? error.message : 'Sumber media tidak tersedia.' }));
    }
  };
}
