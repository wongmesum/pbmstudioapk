import {createSongProxy,boundedBody,ProxyError} from './secure-song-proxy.mjs';
import {Readable} from 'node:stream';
import {createGpuSystem} from './gpu-beta/gpu-system.mjs';
import {createGpuPolicyStore} from './gpu-policy-store.mjs';
import {createGpuCapabilities} from './higgsfield-gpu-capabilities.mjs';
import {createTierHttp} from './gpu-tier-http.mjs';
import { createFileVault } from './higgsfield-file-vault.mjs';
import { createAdminConnection } from './higgsfield-admin-connection.mjs';
import { createAdminHttp } from './higgsfield-admin-http.mjs';
import {createAudioHandlers} from './audio-handlers.mjs';
import {createSpeechHandlers} from './speech-handlers.mjs';
import {createMergeAudio} from './merge-audio.mjs';
import {createSongService} from './song-service.mjs';
import {createCoverStorage} from './song-cover-storage.mjs';
import {createSongHttp} from './song-http.mjs';
import {createMetadataHandlers} from './metadata-handlers.mjs';
import {createVoiceOutput} from './voice-output.mjs';
import {createFeatureHandlers} from './feature-handlers.mjs';
import {createGrantStore} from './oauth-core.mjs';
import {createOAuthHttp} from './oauth-http.mjs';
import {createLicenseOAuth} from './license-oauth.mjs';
import {createMcpProtected} from './mcp-protected.mjs';
// server.mjs --- the tiruan's own backend.
//
// It speaks the same surface the original front calls: the device gate
// (/api/public/access), the admin server functions (/_serverFn/<hash>), the
// media proxies (quran, song-download, suno-media, song-proxy), and the
// voice/AI proxies that forward to Gemini, ElevenLabs, Kie.ai.
// Everything the original answered from its own Supabase/origin is answered
// here from a local store; generative work needs the visitor's own provider
// key, exactly as the original does.

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CELL = path.resolve(HERE, '..');
const SITE = path.join(CELL, 'site');
const DATA = process.env.BPM_DATA || path.join(CELL, 'data');
const PORT = Number(process.env.BPM_PORT || 8791);
const HOST = '127.0.0.1';

const CFG = {
  adminUser: process.env.BPM_ADMIN_USER || 'admin',
  adminPass: process.env.BPM_ADMIN_PASS || 'bangpay',
  geminiKey: process.env.BPM_GEMINI_KEY || '',
  trialHours: Number(process.env.BPM_TRIAL_HOURS || 24),
  trialExports: Number(process.env.BPM_TRIAL_EXPORTS || 20),
};

// --- tiny store -------------------------------------------------------

const STORE = path.join(DATA, 'store.json');
let store = { licenses: [], trials: [], exportCounts: {}, sessions: {} };

function loadStore() {
  try {
    store = JSON.parse(fs.readFileSync(STORE, 'utf8'));
  } catch {}
  store.licenses ||= [];
  store.trials ||= [];
  store.exportCounts ||= {};
  store.sessions ||= {};
  store.licenseSessions ||= {};
}
let saveTimer = null;
function saveStore() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdir(DATA, { recursive: true }, () => {
      fs.writeFile(STORE, JSON.stringify(store, null, 1), () => {});
    });
  }, 120);
}
loadStore();

const now = () => Date.now();
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const code6 = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

// --- answers ----------------------------------------------------------

function json(res, status, value, extra = {}) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(body);
}

function fail(res, status, message) {
  json(res, status, { message });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.webmanifest': 'application/manifest+json',
};

// --- request helpers --------------------------------------------------

function readBody(req, limit = 40 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const MAX_JSON = 1 << 20;
async function readJson(req) {
  const raw = await readBody(req, MAX_JSON);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    return {};
  }
}

// A minimal multipart reader: fields and files, buffered whole. The audio the
// app sends is a few megabytes at most.
function parseMultipart(body, contentType) {
  const mark = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!mark) return { fields: {}, files: {} };
  const boundary = Buffer.from('--' + (mark[1] || mark[2]).trim());
  const fields = {};
  const files = {};
  let at = body.indexOf(boundary);
  while (at >= 0) {
    at += boundary.length;
    if (body.slice(at, at + 2).toString() === '--') break;
    if (body.slice(at, at + 2).toString() === '\r\n') at += 2;
    const end = body.indexOf(boundary, at);
    if (end < 0) break;
    let part = body.slice(at, end);
    if (part.slice(-2).toString() === '\r\n') part = part.slice(0, -2);
    const split = part.indexOf('\r\n\r\n');
    if (split < 0) { at = end; continue; }
    const head = part.slice(0, split).toString('utf8');
    const payload = part.slice(split + 4);
    const name = /name="([^"]*)"/i.exec(head)?.[1];
    const filename = /filename="([^"]*)"/i.exec(head)?.[1];
    const type = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1];
    if (name && filename) files[name] = { filename, type: type || 'application/octet-stream', data: payload };
    else if (name) fields[name] = payload.toString('utf8');
    at = end;
  }
  return { fields, files };
}

function clientIp(req) {
  const remote = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const forwarded = String(req.headers['x-real-ip'] || '').trim();
  return (remote === '127.0.0.1' || remote === '::1') && net.isIP(forwarded) ? forwarded : remote;
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return out;
}

// --- access gate ------------------------------------------------------

const sameIds = (row, id) =>
  id && [row.device_id, row.hardware_id, row.device_lock, ...(row.alt_ids || [])].filter(Boolean).includes(id);

function findLicense(body) {
  const ids = [body.deviceId, body.hardwareId, body.deviceLock, body.legacyHardwareId, ...(body.altIds || [])].filter(Boolean);
  const matches = store.licenses.filter((row) => ids.some((id) => sameIds(row, id)));
  return matches.filter((row) => fresh(row)).reduce((best, row) => !best || (row.expires_at || Infinity) > (best.expires_at || Infinity) ? row : best, null) || matches[0];
}

const fresh = (row) => row && !row.revoked && (!row.expires_at || row.expires_at > now());

function trialFor(body) {
  const ids = [body.deviceId, body.hardwareId, body.deviceLock, ...(body.altIds || [])].filter(Boolean);
  return store.trials.find((row) => ids.some((id) => sameIds(row, id)));
}

// A valid license requires both a server-issued secret and the registered device identity.
const LICENSE_COOKIE = 'studio_license';
const SESSION_LIFETIME_MS = 5 * 365 * 86400000;
const tokenHash = (token) => crypto.createHash('sha256').update(token).digest('hex');
function licenseForSession(req, body) {
  const token = cookies(req)[LICENSE_COOKIE] || '';
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const entry = store.licenseSessions[tokenHash(token)];
  if (!entry || entry.expires <= now()) return null;
  const row = store.licenses.find((one) => one.id === entry.licenseId);
  const ids = [body.deviceId, body.hardwareId, body.deviceLock, body.legacyHardwareId, ...(Array.isArray(body.altIds) ? body.altIds : [])].filter((id) => typeof id === 'string' && id);
  return row && fresh(row) && ids.some((id) => sameIds(row, id)) ? row : null;
}
function newLicenseSession(row) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = now() + SESSION_LIFETIME_MS;
  // Keep a bounded number of credentials per license and remove expired entries.
  const own = [];
  for (const [hash, entry] of Object.entries(store.licenseSessions)) {
    if (!entry || entry.expires <= now()) delete store.licenseSessions[hash];
    else if (entry.licenseId === row.id) own.push([hash, entry.expires]);
  }
  own.sort((a, b) => a[1] - b[1]);
  while (own.length >= 5) delete store.licenseSessions[own.shift()[0]];
  store.licenseSessions[tokenHash(token)] = {licenseId: row.id, expires};
  return `${LICENSE_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(SESSION_LIFETIME_MS / 1000)}`;
}
function revokeLicenseSessions(id) {
  for (const [hash, entry] of Object.entries(store.licenseSessions)) if (entry?.licenseId === id) delete store.licenseSessions[hash];
}
// Persist rate limits separately from customer records. Values contain hashed IPs only.
const LIMITS_FILE = path.join(DATA, 'security-limits.json');
const ACTIVATION_WINDOW_MS = 10 * 60000;
const TRIAL_WINDOW_MS = 24 * 3600000;
let limitsLoadError = null;
let limits = {version: 1, activations: {}, trials: {}};
try {
  const parsed = JSON.parse(fs.readFileSync(LIMITS_FILE, 'utf8'));
  if (parsed?.version !== 1 || !parsed.activations || Array.isArray(parsed.activations) || typeof parsed.activations !== 'object' || !parsed.trials || Array.isArray(parsed.trials) || typeof parsed.trials !== 'object') throw new Error('Invalid security limits data');
  limits = parsed;
} catch (error) {
  if (error?.code !== 'ENOENT') limitsLoadError = error;
}
const rateKey = (ip) => crypto.createHash('sha256').update('studio-rate-v1:').update(String(ip || 'unknown')).digest('hex');
function ensureLimitsLoaded() {
  if (limitsLoadError) throw new Error('Data batas keamanan tidak dapat dibaca. Hubungi admin.');
}
function pruneLimits() {
  const stamp = now();
  for (const [group, window] of [['activations', ACTIVATION_WINDOW_MS], ['trials', TRIAL_WINDOW_MS]]) {
    for (const [key, item] of Object.entries(limits[group])) {
      if (!item || !Number.isFinite(item.first) || !Number.isInteger(item.count) || item.count < 0 || stamp - item.first >= window) delete limits[group][key];
    }
  }
}
function saveLimits() {
  ensureLimitsLoaded();
  fs.mkdirSync(DATA, {recursive: true, mode: 0o700});
  const temp = LIMITS_FILE + '.' + process.pid + '.tmp';
  let fd;
  try {
    fd = fs.openSync(temp, 'w', 0o600);
    fs.writeFileSync(fd, JSON.stringify(limits));
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(temp, LIMITS_FILE);
    fs.chmodSync(LIMITS_FILE, 0o600);
  } catch (error) {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(temp); } catch {}
    throw error;
  }
}
function activationAllowed(ip) {
  ensureLimitsLoaded(); pruneLimits();
  return (limits.activations[rateKey(ip)]?.count || 0) < 8;
}
function activationFailed(ip) {
  ensureLimitsLoaded(); pruneLimits();
  const key = rateKey(ip), item = limits.activations[key] || {first: now(), count: 0};
  item.count++; limits.activations[key] = item; saveLimits();
}
function clearActivationFailures(ip) {
  ensureLimitsLoaded(); pruneLimits();
  const key = rateKey(ip);
  if (Object.hasOwn(limits.activations, key)) { delete limits.activations[key]; saveLimits(); }
}
function allowTrialStart(ip) {
  ensureLimitsLoaded(); pruneLimits();
  const key = rateKey(ip), item = limits.trials[key] || {first: now(), count: 0};
  if (item.count >= 10) return false;
  item.count++; limits.trials[key] = item; saveLimits(); return true;
}
function statusOf(body, req) {
  const license = licenseForSession(req, body);
  const trial = trialFor(body);
  if (license) return {mode: 'license', tier: license.tier === 'ultimate_pro' ? 'ultimate_pro' : 'pro', expiresAt: iso(license.expires_at), trialUsed: Boolean(trial), serverTime: new Date().toISOString()};
  // Existing customers verify their code once to upgrade their device to a secure session.
  const knownLicense = findLicense(body);
  if (knownLicense) return {
    mode: 'none', trialUsed: Boolean(trial),
    message: !fresh(knownLicense) ? (knownLicense.revoked ? 'Lisensi ini dinonaktifkan.' : 'Masa lisensi sudah berakhir.') : 'Untuk keamanan, masukkan kembali kode lisensi pada perangkat ini.',
    serverTime: new Date().toISOString(),
  };
  if (trial && trial.expires_at > now()) return {mode: 'trial', startedAt: iso(trial.started_at), expiresAt: iso(trial.expires_at), trialUsed: true, serverTime: new Date().toISOString()};
  return {mode: 'none', trialUsed: Boolean(trial), serverTime: new Date().toISOString()};
}

const validDeviceId = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 512;

function identityOf(body, req) {
  return {
    device_id: body.deviceId || null,
    hardware_id: body.hardwareId || null,
    device_lock: body.deviceLock || body.hardwareId || null,
    device_model: body.deviceModel || null,
    legacy_hardware_id: body.legacyHardwareId || null,
    alt_ids: Array.isArray(body.altIds) ? body.altIds : [],
    device_info: body.deviceInfo || null,
    ip: clientIp(req),
  };
}

async function accessRoute(req, res) {
  const body = await readJson(req);
  const action = String(body.action || 'status');
  const stamp = new Date().toISOString();

  if (action === 'status') return json(res, 200, statusOf(body, req));

  if (action === 'trial') {
    const had = trialFor(body);
    if (had) return json(res, 200, statusOf(body, req));
    if (!validDeviceId(body.deviceId) || !validDeviceId(body.deviceLock || body.hardwareId)) return fail(res, 400, 'Identitas perangkat belum lengkap. Muat ulang dan coba lagi.');
    if (!allowTrialStart(clientIp(req))) return fail(res, 429, 'Terlalu banyak percobaan trial dari jaringan ini. Coba lagi nanti.');
    const row = {
      id: crypto.randomUUID(),
      ...identityOf(body, req),
      started_at: now(),
      expires_at: now() + CFG.trialHours * 3600 * 1000,
      created_at: stamp,
    };
    store.trials.push(row);
    saveStore();
    return json(res, 200, statusOf(body, req));
  }

  if (action === 'activate') {
    const ip = clientIp(req);
    if (!activationAllowed(ip)) return json(res, 200, {mode: 'none', message: 'Terlalu banyak percobaan. Tunggu 10 menit sebelum mencoba lagi.', serverTime: stamp});
    const reject = (message) => { activationFailed(ip); return json(res, 200, {mode:'none', message, serverTime:stamp}); };
    const code = String(body.code || '').replace(/\D/g, '');
    const license = store.licenses.find((row) => row.code === code);
    if (!license) return reject('Kunci lisensi tidak dikenal.');
    if (license.revoked) return reject('Lisensi ini dinonaktifkan.');
    const ident = identityOf(body, req);
    if (!validDeviceId(ident.device_id) || !validDeviceId(ident.device_lock)) return reject('Identitas perangkat belum lengkap. Muat ulang dan coba lagi.');
    const bound = license.device_lock || license.hardware_id;
    if (bound && bound !== ident.device_lock && !sameIds(license, ident.device_id)) return reject('Lisensi sudah terikat ke perangkat lain. Hubungi admin untuk reset perangkat.');
    if (license.expires_at && license.expires_at <= now()) return reject('Masa lisensi sudah berakhir. Perpanjang melalui admin.');
    clearActivationFailures(ip);
    if (!bound) Object.assign(license, ident);
    if (!license.activated_at) {
      license.activated_at = now();
      const days = license.duration_days == null ? 30 : Number(license.duration_days);
      if (!license.expires_at) license.expires_at = days === 0 ? null : now() + days * 86400000;
    }
    const cookie = newLicenseSession(license);

    saveStore();
    return json(res, 200, {mode:'license', expiresAt:iso(license.expires_at), trialUsed:Boolean(trialFor(body)), serverTime:stamp}, {'set-cookie':cookie});
  }

  if (action === 'consume') {
    const status = statusOf(body, req);
    if (status.mode === 'license') return json(res, 200, { allowed: true, limited: false, mode: 'license', serverTime: stamp });
    if (status.mode !== 'trial')
      return json(res, 200, { allowed: false, message: 'Status akses tidak dikenali. Muat ulang halaman.', serverTime: stamp });
    const key = body.deviceId || body.hardwareId || 'anon';
    const used = store.exportCounts[key] || 0;
    if (used >= CFG.trialExports)
      return json(res, 200, {
        allowed: false,
        limited: true,
        used,
        limit: CFG.trialExports,
        remaining: 0,
        message: 'Batas export mode trial sudah habis. Masukkan kunci lisensi untuk lanjut.',
        serverTime: stamp,
      });
    store.exportCounts[key] = used + 1;
    saveStore();
    return json(res, 200, {
      allowed: true,
      limited: true,
      used: used + 1,
      limit: CFG.trialExports,
      remaining: CFG.trialExports - used - 1,
      serverTime: stamp,
    });
  }

  json(res, 400, { error: `aksi tidak dikenal: ${action}` });
}

// What every /api/ route below the gate asks first: the device the caller
// sends must hold a live trial or licence.
function accessOf(req) {
  const body = {
    deviceId: req.headers['x-device-id'],
    hardwareId: req.headers['x-hardware-id'],
    deviceLock: req.headers['x-device-lock'],
    legacyHardwareId: req.headers['x-legacy-hardware-id'],
    altIds: String(req.headers['x-alt-ids'] || '').split(',').filter(Boolean),
    deviceModel: req.headers['x-device-model'],
  };
  if (!body.deviceId && !body.hardwareId) return { ok: false, status: 'none' };
  const status = statusOf(body, req);
  return { ok: status.mode === 'license' || status.mode === 'trial', status: status.mode, body };
}

function gate(handler, { optional = false } = {}) {
  return async (req, res) => {
    const acc = accessOf(req);
    if (!acc.ok && !optional) return fail(res, 401, 'Akses aplikasi diperlukan.');
    req.access = acc;
    return handler(req, res);
  };
}

// Audio uploads use unguessable URLs so music providers can fetch a source file.
const SONG_UPLOAD_DIR = path.join(DATA, 'song-uploads');
async function uploadSongAudio(req, res, url) {
  const ext = String(url.searchParams.get('ext') || '').toLowerCase();
  const types = {mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4'};
  if (!types[ext]) return fail(res, 400, 'Format audio tidak didukung.');
  const limit = 50 * 1024 * 1024;
  if (Number(req.headers['content-length'] || 0) > limit) return fail(res, 413, 'Ukuran audio maksimal 50 MB.');
  let bytes;
  try { bytes = await readBody(req, limit); } catch { return; }
  if (!bytes.length) return fail(res, 400, 'File audio kosong.');
  const id = crypto.randomBytes(24).toString('hex') + '.' + ext;
  await fsp.mkdir(SONG_UPLOAD_DIR, {recursive: true, mode: 0o700});
  await fsp.writeFile(path.join(SONG_UPLOAD_DIR, id), bytes, {flag: 'wx', mode: 0o600});
  return json(res, 200, {ok: true, path: id});
}
async function getSongAudio(req, res, url) {
  const id = url.searchParams.get('path') || '';
  if (!/^[a-f0-9]{48}\.(mp3|wav|m4a)$/.test(id)) return fail(res, 404, 'Audio tidak ditemukan.');
  const filename = path.join(SONG_UPLOAD_DIR, id);
  const stat = await fsp.stat(filename).catch(() => null);
  if (!stat || !stat.isFile()) return fail(res, 404, 'Audio tidak ditemukan.');
  const type = {mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4'}[id.split('.').pop()];
  res.writeHead(200, {'content-type': type, 'content-length': stat.size, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff'});
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filename).pipe(res);
}

// Admin-controlled shared keys stay on the server; API responses expose status only.
const SHARED_KEYS_FILE = path.join(DATA, 'provider-keys.json');
function readSharedKeys() { try { return JSON.parse(fs.readFileSync(SHARED_KEYS_FILE, 'utf8')); } catch { return {}; } }
async function adminProviderKeys(req, res) {
  if (!adminOk(req)) return fail(res, 401, 'Sesi admin diperlukan.');
  if (req.method === 'GET') { const keys = readSharedKeys(); return json(res, 200, {configured: Object.fromEntries(['river','groq','deepgram','youtube','gemini','elevenlabs'].map(k=>[k, Boolean(keys[k])]))}); }
  if (req.method !== 'POST') return fail(res, 405, 'Metode tidak didukung.');
  if (req.headers.origin !== 'https://studio.bangalimin.com' || !(req.headers['content-type'] || '').startsWith('application/json')) return fail(res, 403, 'Asal permintaan tidak valid.');
  const body = await readJson(req), provider = body.provider, value = body.key;
  if (!['river','groq','deepgram','youtube','gemini','elevenlabs'].includes(provider) || typeof value !== 'string' || value.length > 512 || /[\r\n]/.test(value)) return fail(res, 400, 'Key tidak valid.');
  const keys = readSharedKeys(); if (value.trim()) keys[provider] = value.trim(); else delete keys[provider];
  await fsp.mkdir(DATA, {recursive:true}); const tmp = SHARED_KEYS_FILE + '.tmp'; await fsp.writeFile(tmp, JSON.stringify(keys), {mode:0o600}); await fsp.rename(tmp, SHARED_KEYS_FILE); await fsp.chmod(SHARED_KEYS_FILE, 0o600);
  return json(res, 200, {ok:true, configured:Boolean(keys[provider])});
}
function sharedAllowance(req, res) {
  const day = new Date().toISOString().slice(0,10), id = String(req.access?.body?.deviceId || req.access?.body?.hardwareId || '');
  const digest = crypto.createHash('sha256').update(id).digest('hex');
  const usage = store.sharedUsage ||= {}; if (usage.day !== day) { usage.day=day; usage.total=0; usage.devices={}; }
  if ((usage.total||0)>=500 || (usage.devices[digest]||0)>=50) { fail(res, 429, 'Batas pemakaian AI harian sudah tercapai.'); return false; }
  usage.total=(usage.total||0)+1; usage.devices[digest]=(usage.devices[digest]||0)+1; saveStore(); return true;
}
async function generateRiverLyrics(req,res) {
  const key=readSharedKeys().river; if (!key) return fail(res, 503, 'API key River belum diatur admin.');
  const body=await readJson(req), prompt=String(body.prompt||'').trim(); if (!prompt || prompt.length>2000) return fail(res,400,'Tema lirik tidak valid.');
  if (!sharedAllowance(req,res)) return;
  const upstream=await fetch('https://api.river.ai/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${key}`},body:JSON.stringify({model:'deepseek-ai/DeepSeek-V4.1-Flash',messages:[{role:'system',content:'Create original song lyrics from the user request. Return lyrics only, with verse and chorus labels. Follow requested language. Do not imitate named artists.'},{role:'user',content:prompt}],max_tokens:2500}),signal:AbortSignal.timeout(120000)});
  if(!upstream.ok) return fail(res,502,`River gagal (HTTP ${upstream.status}).`); const data=await upstream.json(); const text=data?.choices?.[0]?.message?.content; if(typeof text!=='string'||!text.trim()) return fail(res,502,'River tidak mengembalikan lirik.'); return json(res,200,{text:text.trim()});
}

// Optional text-only cleanup of locally transcribed lyrics using the visitor's River key.
async function polishRiverLyrics(req, res) {
  const key = String(readSharedKeys().river || '').trim();
  if (!key || key.length > 512 || /[\r\n]/.test(key)) return fail(res, 400, 'Masukkan API key River yang valid.');
  const body = await readJson(req);
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 500 || body.lines.some(x => typeof x !== 'string' || x.length > 1000)) return fail(res, 400, 'Data lirik tidak valid.');
  if (!sharedAllowance(req, res)) return;
  const upstream = await fetch('https://api.river.ai/v1/chat/completions', {
    method: 'POST', headers: {'content-type': 'application/json', authorization: `Bearer ${key}`},
    body: JSON.stringify({model: 'deepseek-ai/DeepSeek-V4.1-Flash', messages: [
      {role: 'system', content: 'Correct spelling and punctuation only. Preserve the original language and meaning, do not invent lyrics. Return ONLY a JSON array of strings with exactly the same number and order of items as the input. No markdown.'},
      {role: 'user', content: JSON.stringify(body.lines)}], temperature: 0, max_tokens: 4000}),
    signal: AbortSignal.timeout(120000),
  });
  if (!upstream.ok) return fail(res, upstream.status === 401 ? 401 : 502, `River menolak permintaan (HTTP ${upstream.status}).`);
  const result = await upstream.json();
  const content = result?.choices?.[0]?.message?.content;
  let lines; try { lines = JSON.parse(String(content).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); } catch { return fail(res, 502, 'River tidak mengembalikan format lirik yang sesuai.'); }
  if (!Array.isArray(lines) || lines.length !== body.lines.length || lines.some(x => typeof x !== 'string' || x.length > 1000)) return fail(res, 502, 'Jumlah baris River tidak cocok; hasil tidak diterapkan.');
  return json(res, 200, {lines});
}

async function providerSpeech(req, res, url) {
  const provider = url.searchParams.get('provider');
  const language = url.searchParams.get('language') || '';
  const key = String(readSharedKeys()[provider] || '').trim();
  if (!['groq', 'deepgram'].includes(provider) || !key || key.length > 512 || /[\r\n]/.test(key)) return fail(res, 400, 'Penyedia atau API key tidak valid.');
  if (language && !/^[a-z]{2}$/.test(language)) return fail(res, 400, 'Bahasa tidak valid.');
  let audio; try { audio = await readBody(req, 8 * 1024 * 1024); } catch { return; }
  if (!audio.length) return fail(res, 400, 'Audio kosong.');
  if (!sharedAllowance(req, res)) return;
  const audioType = req.headers['content-type'] === 'audio/mpeg' && (audio.toString('ascii',0,3) === 'ID3' || (audio[0] === 255 && (audio[1] & 224) === 224)) ? 'audio/mpeg' : 'audio/wav';
  let upstream;
  if (provider === 'groq') {
    const form = new FormData();
    form.append('file', new Blob([audio], {type: audioType}), audioType === 'audio/mpeg' ? 'audio.mp3' : 'audio.wav');
    form.append('model', 'whisper-large-v3-turbo'); form.append('response_format', 'verbose_json'); form.append('timestamp_granularities[]', 'segment');
    if (language) form.append('language', language);
    upstream = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {method:'POST', headers:{authorization:`Bearer ${key}`}, body:form, signal:AbortSignal.timeout(120000)});
  } else {
    const query = new URLSearchParams({model:'nova-2', smart_format:'true', utterances:'true'});
    if (language) query.set('language', language);
    upstream = await fetch(`https://api.deepgram.com/v1/listen?${query}`, {method:'POST', headers:{authorization:`Token ${key}`, 'content-type':audioType}, body:audio, signal:AbortSignal.timeout(120000)});
  }
  if (!upstream.ok) return fail(res, upstream.status === 401 || upstream.status === 403 ? 401 : 502, `${provider} menolak permintaan (HTTP ${upstream.status}).`);
  const result = await upstream.json();
  let raw = provider === 'groq' ? result.segments : result?.results?.utterances;
  if (provider === 'deepgram' && !raw?.length) raw = result?.results?.channels?.[0]?.alternatives?.[0]?.words?.map(w => ({text:w.punctuated_word || w.word, start:w.start, end:w.end}));
  const segments = (Array.isArray(raw) ? raw : []).map(x => ({text:String(x.text ?? x.transcript ?? '').trim(), start:Number(x.start), end:Number(x.end)})).filter(x=>x.text && Number.isFinite(x.start) && Number.isFinite(x.end) && x.start >= 0 && x.end > x.start);
  return json(res, 200, {segments});
}

// --- upstream helpers -------------------------------------------------

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';

async function pipeUpstream(res, upstream) {
  const type = upstream.headers.get('content-type') || 'application/octet-stream';
  const length = upstream.headers.get('content-length');
  const disposition = upstream.headers.get('content-disposition');
  const extra = { 'content-type': type, 'cache-control': 'no-store' };
  if (length) extra['content-length'] = length;
  if (disposition) extra['content-disposition'] = disposition;
  res.writeHead(upstream.status, extra);
  if (!upstream.body) return res.end();
  for await (const chunk of upstream.body) res.write(chunk);
  res.end();
}

function upstreamMessage(text) {
  try {
    const parsed = JSON.parse(text);
    return parsed?.error?.message || parsed?.message || parsed?.error || text.slice(0, 400);
  } catch {
    return text.slice(0, 400);
  }
}

// --- media proxies ----------------------------------------------------

async function quranRoute(req, res, url) {
  const target = String(url.searchParams.get('path') || '').replace(/^\/+/, '');
  if (!/^[a-z0-9._/-]+$/i.test(target)) return fail(res, 400, 'path tidak valid');
  await new Promise((resolve) => {
    const upstream = https.get('https://api.alquran.cloud/v1/' + target, {
      family: 4, timeout: 15000, headers: { accept: 'application/json', 'user-agent': UA },
    }, response => {
      const status = response.statusCode || 502;
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': status === 200 ? 'public, max-age=3600' : 'no-store' });
      response.on('error', () => { if (!res.destroyed) res.destroy(); resolve(); });
      response.on('end', resolve);
      response.pipe(res);
    });
    upstream.on('timeout', () => upstream.destroy(new Error('waktu koneksi habis')));
    upstream.on('error', () => { if (!res.headersSent) fail(res, 502, 'Sumber Al-Quran tidak dapat dihubungi.'); else res.destroy(); resolve(); });
    res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
  });
}

async function downloadRoute(req, res, url) {
  const raw = url.searchParams.get('url');
  if (!raw) return fail(res, 400, 'url kosong');
  let target;
  try {
    target = new URL(raw);
  } catch {
    return fail(res, 400, 'url tidak valid');
  }
  if (!/^https?:$/.test(target.protocol)) return fail(res, 400, 'hanya http(s)');
  const name = (url.searchParams.get('name') || 'unduhan').replace(/[^\w. -]+/g, '_');
  const inline = url.searchParams.get('inline') === '1';
  const upstream = await fetch(target, { headers: { 'user-agent': UA, accept: '*/*' } });
  if (!upstream.ok) return fail(res, upstream.status, `sumber menolak (${upstream.status})`);
  const type = upstream.headers.get('content-type') || 'application/octet-stream';
  const length = upstream.headers.get('content-length');
  const headers = {
    'content-type': type,
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"`,
    'cache-control': 'no-store',
  };
  if (length) headers['content-length'] = length;
  res.writeHead(200, headers);
  for await (const chunk of upstream.body) res.write(chunk);
  res.end();
}

// Resolve public Suno songs without accepting arbitrary upstream hosts.
const sunoCache = new Map();
function sunoRequest(target, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(target, { family: 4, timeout: 20000, headers: { 'user-agent': UA, ...headers } }, resolve);
    req.on('timeout', () => req.destroy(new Error('Sumber Suno tidak merespons.')));
    req.on('error', reject);
  });
}
async function sunoInfo(id) {
  const saved = sunoCache.get(id);
  if (saved && saved.until > Date.now()) return saved;
  const upstream = await sunoRequest(`https://suno.com/song/${id}`);
  if (upstream.statusCode !== 200) { upstream.resume(); throw new Error('Lagu tidak tersedia atau bukan lagu publik.'); }
  const chunks = []; let size = 0;
  for await (const chunk of upstream) { size += chunk.length; if (size > 4 * 1024 * 1024) throw new Error('Halaman lagu terlalu besar.'); chunks.push(chunk); }
  const html = Buffer.concat(chunks).toString('utf8');
  const decoded = html.replace(/\\"/g, '"').replace(/\\u0026/g, '&');
  const meta = (name) => {
    const tag = html.match(new RegExp(`<meta[^>]*property=["']${name}["'][^>]*>`, 'i'))?.[0] || '';
    return (tag.match(/content=["']([^"']*)["']/i)?.[1] || '').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>');
  };
  const safeId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m4a = decoded.match(new RegExp(`https://d2lwuy8qc234o3\\.cloudfront\\.net/1/clip/${safeId}\\.m4a`));
  const video = decoded.includes(`https://cdn1.suno.ai/${id}.mp4`);
  const artist = decoded.match(/\"display_name\":\"([^\"]+)\",\"handle\":/i)?.[1] || '';
  const info = { id, title: meta('og:title') || `Suno ${id}`, artist, duration: 0, tags: '', imageUrl: meta('og:image') || '', audio: m4a ? m4a[0] : `https://cdn1.suno.ai/${id}.mp3`, video: video ? `https://cdn1.suno.ai/${id}.mp4` : null, until: Date.now() + 10 * 60 * 1000 };
  if (sunoCache.size >= 200) sunoCache.delete(sunoCache.keys().next().value);
  sunoCache.set(id, info); return info;
}
async function sunoMediaRoute(req, res, url) {
  const id = String(url.searchParams.get('id') || '');
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) return fail(res, 400, 'ID lagu tidak valid');
  const kind = url.searchParams.get('kind') || 'audio';
  if (!['audio','video'].includes(kind)) return fail(res, 400, 'Jenis media tidak didukung');
  const info = await sunoInfo(id.toLowerCase()); const target = info[kind];
  if (!target) return fail(res, 404, 'Video tidak tersedia untuk lagu ini.');
  const upstream = await sunoRequest(target, req.headers.range ? { range: req.headers.range } : {});
  if (![200,206].includes(upstream.statusCode)) { upstream.resume(); return fail(res, upstream.statusCode || 502, 'Media tidak tersedia atau akses ditolak oleh Suno.'); }
  const ext = kind === 'video' ? 'mp4' : target.endsWith('.m4a') ? 'm4a' : 'mp3';
  const name = (url.searchParams.get('name') || `suno-${id}`).replace(/[^\w. -]+/g, '_');
  const headers = { 'content-type': kind === 'video' ? 'video/mp4' : ext === 'm4a' ? 'audio/mp4' : 'audio/mpeg', 'x-audio-ext': ext, 'cache-control': 'no-store' };
  for (const key of ['content-length','content-range','accept-ranges']) if (upstream.headers[key]) headers[key] = upstream.headers[key];
  if (url.searchParams.get('dl') === '1') headers['content-disposition'] = `attachment; filename="${name}.${ext}"`;
  res.writeHead(upstream.statusCode, headers); upstream.pipe(res);
}

// YouTube Data API: public statistics only; private watch time is never guessed.
async function youtubeJson(resource, params, key) {
  const query = new URLSearchParams({ ...params, key });
  const upstream = await sunoRequest(`https://www.googleapis.com/youtube/v3/${resource}?${query}`);
  const parts = []; let size = 0;
  for await (const chunk of upstream) { size += chunk.length; if (size > 4 * 1024 * 1024) throw new Error('Respons YouTube terlalu besar.'); parts.push(chunk); }
  let data; try { data = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new Error('Respons YouTube tidak dapat dibaca.'); }
  if (upstream.statusCode !== 200) throw new Error(`YouTube menolak permintaan (HTTP ${upstream.statusCode}). Periksa API key dan kuota.`);
  return data;
}
async function youtubeAnalyze(req, res) {
  const key = String(readSharedKeys().youtube || '').trim();
  if (!key) return fail(res, 503, 'API key YouTube Data belum diatur di panel admin.');
  const body = await readJson(req); let input;
  try { input = new URL(String(body.url || '')); } catch { return fail(res, 400, 'Masukkan URL channel YouTube yang valid.'); }
  if (input.protocol !== 'https:' || !['youtube.com','www.youtube.com','m.youtube.com'].includes(input.hostname.toLowerCase())) return fail(res, 400, 'Gunakan URL channel youtube.com.');
  const m = input.pathname.match(/^\/(?:channel\/(UC[\w-]{22})|(@[\w.\-]+)|user\/([\w.-]+))\/?(?:videos\/?)?$/i);
  if (!m) return fail(res, 400, 'Gunakan URL @handle, /channel/ID, atau /user/nama.');
  if (!sharedAllowance(req, res)) return;
  try {
    const selector = m[1] ? {id:m[1]} : m[2] ? {forHandle:m[2]} : {forUsername:m[3]};
    const listing = await youtubeJson('channels', {part:'snippet,statistics,contentDetails', ...selector}, key);
    const channel = listing.items?.[0]; if (!channel) return fail(res, 404, 'Channel tidak ditemukan atau tidak tersedia.');
    const st = channel.statistics || {};
    if (st.hiddenSubscriberCount || st.subscriberCount == null) return fail(res, 422, 'Jumlah subscriber tidak tersedia untuk channel ini.');
    const playlist = channel.contentDetails?.relatedPlaylists?.uploads;
    const items = playlist ? (await youtubeJson('playlistItems', {part:'contentDetails',playlistId:playlist,maxResults:'50'},key)).items || [] : [];
    const ids = items.map(x=>x.contentDetails?.videoId).filter(Boolean);
    const videos = ids.length ? (await youtubeJson('videos',{part:'snippet,statistics,contentDetails',id:ids.join(',')},key)).items || [] : [];
    const list = videos.filter(x=>x.statistics?.viewCount != null).map(x=>({id:x.id,title:x.snippet?.title||'',publishedAt:x.snippet?.publishedAt||new Date().toISOString(),thumbnail:x.snippet?.thumbnails?.medium?.url||x.snippet?.thumbnails?.default?.url||'',views:Number(x.statistics?.viewCount||0),likes:x.statistics?.likeCount == null ? null : Number(x.statistics.likeCount),comments:x.statistics?.commentCount == null ? null : Number(x.statistics.commentCount)}));
    const sorted=list.map(x=>x.views).sort((a,b)=>a-b);const median=sorted.length ? sorted[Math.floor(sorted.length/2)] : 0;
    for(const v of list){v.ratio=median?v.views/median:0;v.tier=v.ratio>=2?'unggulan':v.ratio>=0.5?'stabil':'lemah';}
    const avg=list.length?list.reduce((a,b)=>a+b.views,0)/list.length:0, subs=Number(st.subscriberCount), viewsPerSub=subs?avg/subs:0;
    const known=list.filter(v=>v.likes!=null && v.comments!=null);const knownViews=known.reduce((a,v)=>a+v.views,0);const engagementRate=known.length&&knownViews?100*known.reduce((a,v)=>a+v.likes+v.comments,0)/knownViews:null;
    const dates=list.map(v=>Date.parse(v.publishedAt)).filter(Number.isFinite);const months=dates.length>1?Math.max(1,(Math.max(...dates)-Math.min(...dates))/(30.44*86400000)):null;const uploadsPerMonth=months?list.length/months:null;
    const score=Math.round(Math.min(100,viewsPerSub*100));const grade='perkiraan jangkauan';
    const analysis={score,grade,avgViews:avg,viewsPerSub,engagementRate,uploadsPerMonth,shortsShare:null,groups:{unggulan:list.filter(v=>v.tier==='unggulan').length,stabil:list.filter(v=>v.tier==='stabil').length,lemah:list.filter(v=>v.tier==='lemah').length},monetization:null,story:`Analisis menggunakan ${list.length} video publik terbaru yang tersedia. Skor hanya mencerminkan rata-rata tayangan dibanding subscriber, bukan penilaian resmi YouTube.`,findings:['Status monetisasi dan jam tonton tidak tersedia melalui data publik.'],suggestions:['Bandingkan hasil ini dengan data YouTube Studio dan periksa tren dari waktu ke waktu.']};
    return json(res,200,{id:channel.id,channel_id:channel.id,input_url:body.url,title:channel.snippet?.title||'',thumbnail_url:channel.snippet?.thumbnails?.default?.url||'',country:channel.snippet?.country||'',subscriber_count:subs,view_count:Number(st.viewCount||0),video_count:Number(st.videoCount||0),performance_score:score,last_synced_at:new Date().toISOString(),videos:list,analysis});
  } catch(err) { return fail(res,502,err.message||'Gagal mengambil data YouTube.'); }
}

// --- provider proxy (song maker) --------------------------------------

// --- Gemini-backed voice work -----------------------------------------

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const TTS_MODEL = 'gemini-2.5-flash-preview-tts';
const ASR_MODEL = 'gemini-2.5-flash';

function geminiKeys(req) {
  const listed = String(req.headers['x-provider-keys'] || '')
    .split(',')
    .map((one) => one.trim())
    .filter(Boolean);
  const single = String(req.headers['x-gemini-key'] || '').trim();
  if (single && !listed.includes(single)) listed.unshift(single);
  const shared = String(readSharedKeys().gemini || CFG.geminiKey || '').trim();
  if (shared && !listed.includes(shared)) listed.push(shared);
  return listed;
}

function pcmToWav(pcm, rate = 24000, channels = 1) {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write('WAVE', 8);
  head.write('fmt ', 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * channels * 2, 28);
  head.writeUInt16LE(channels * 2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

async function geminiAudio(res, key, payload) {
  const upstream = await fetch(`${GEMINI}/models/${TTS_MODEL}:generateContent?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await upstream.text();
  if (!upstream.ok) {
    res.writeHead(upstream.status, { 'content-type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ message: upstreamMessage(text) }));
  }
  const parsed = JSON.parse(text);
  const part = parsed?.candidates?.[0]?.content?.parts?.find((one) => one.inlineData || one.inline_data);
  const inline = part?.inlineData || part?.inline_data;
  if (!inline?.data) return fail(res, 502, 'mesin suara tidak mengembalikan audio');
  const rate = Number(/rate=(\d+)/.exec(inline.mimeType || inline.mime_type || '')?.[1] || 24000);
  const wav = pcmToWav(Buffer.from(inline.data, 'base64'), rate);
  res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length, 'cache-control': 'no-store' });
  res.end(wav);
}

async function transcribeRoute(req, res) {
  const { fields, files } = parseMultipart(await readBody(req), req.headers['content-type']);
  const audio = files.audio;
  if (!audio || !audio.data.length) return fail(res, 400, 'audio kosong');
  const keys = geminiKeys(req);
  if (!keys.length) return fail(res, 402, 'Tempelkan minimal satu API key Gemini di panel Transkripsi.');
  const prompt = fields.prompt || 'Tuliskan lirik lagu apa adanya dengan ejaan dan tanda baca yang benar, satu baris per frasa.';
  let last = 'Tidak ada API key yang dapat digunakan.';
  for (const key of keys) {
    const upstream = await fetch(`${GEMINI}/models/${ASR_MODEL}:generateContent?key=${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              { inline_data: { mime_type: audio.type || 'audio/wav', data: audio.data.toString('base64') } },
            ],
          },
        ],
        generationConfig: { temperature: 0.2 },
      }),
    });
    const text = await upstream.text();
    if (!upstream.ok) {
      last = upstreamMessage(text);
      continue;
    }
    const parsed = JSON.parse(text);
    const out = (parsed?.candidates?.[0]?.content?.parts || []).map((part) => part.text || '').join('\n').trim();
    if (!out) {
      last = 'Hasil pembacaan kosong.';
      continue;
    }
    return json(res, 200, { text: out });
  }
  fail(res, 502, last);
}

async function voiceCheckRoute(req, res) {
  const body = await readJson(req);
  const key = String(body.key || '').trim();
  if (!key) return json(res, 200, { ok: false, message: 'Key kosong.' });
  const upstream = await fetch(`${GEMINI}/models?key=${encodeURIComponent(key)}`, { headers: { accept: 'application/json' } });
  if (upstream.ok) return json(res, 200, { ok: true, message: 'Kunci aktif.' });
  json(res, 200, { ok: false, message: 'Key ditolak atau Gemini TTS belum aktif.' });
}

async function voTtsRoute(req, res) {
  const body = await readJson(req);
  const text = String(body.text || '').trim();
  if (!text) return fail(res, 400, 'Teks kosong.');
  const keys = geminiKeys(req);
  if (!keys.length) return fail(res, 402, 'Tambahkan API key Gemini terlebih dahulu.');
  const style = String(body.style || '').trim();
  const speed = ({lambat: 0.85, normal: 1, cepat: 1.15})[body.speed] || 1;
  const prompt = `Bacakan dengan gaya ${style || 'natural'}, kecepatan ${speed}x:\n${text}`;
  const speakers = [body.speaker1, body.speaker2].filter(Boolean);
  const speechConfig = speakers.length > 1
    ? {
        multiSpeakerVoiceConfig: {
          speakerVoiceConfigs: [
            { speaker: String(body.speaker1Name || 'Sari').slice(0,40), voiceConfig: { prebuiltVoiceConfig: { voiceName: speakers[0] } } },
            { speaker: String(body.speaker2Name || 'Dimas').slice(0,40), voiceConfig: { prebuiltVoiceConfig: { voiceName: speakers[1] } } },
          ],
        },
      }
    : { voiceConfig: { prebuiltVoiceConfig: { voiceName: speakers[0] || 'Achird' } } };
  let last = 'Tidak ada API key yang dapat digunakan.';
  for (const key of keys) {
    const before = res.headersSent;
    const result = await tryGeminiAudio(key, { contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig } });
    if (result.ok) {
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': result.wav.length, 'cache-control': 'no-store' });
      return res.end(result.wav);
    }
    last = result.message;
  }
  fail(res, 502, last);
}

async function tryGeminiAudio(key, payload) {
  const upstream = await fetch(`${GEMINI}/models/${TTS_MODEL}:generateContent?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await upstream.text();
  if (!upstream.ok) return { ok: false, message: upstreamMessage(text), status: upstream.status };
  const parsed = JSON.parse(text);
  const part = parsed?.candidates?.[0]?.content?.parts?.find((one) => one.inlineData || one.inline_data);
  const inline = part?.inlineData || part?.inline_data;
  if (!inline?.data) return { ok: false, message: 'Hasil suara kosong. Coba ulangi.' };
  const rate = Number(/rate=(\d+)/.exec(inline.mimeType || inline.mime_type || '')?.[1] || 24000);
  return { ok: true, wav: pcmToWav(Buffer.from(inline.data, 'base64'), rate) };
}

async function sharedImageRoute(req, res) {
  const body = await readJson(req);
  const prompt = String(body.prompt || '').trim();
  const aspectRatio = String(body.aspectRatio || '1:1');
  if (!prompt || prompt.length > 4000) return fail(res, 400, 'Isi deskripsi gambar hingga 4000 karakter.');
  if (!['1:1', '16:9', '9:16', '4:3', '3:4'].includes(aspectRatio)) return fail(res, 400, 'Rasio gambar tidak didukung.');
  const key = String(readSharedKeys().gemini || CFG.geminiKey || '').trim();
  if (!key) return fail(res, 402, 'API key Gemini bersama belum diatur di panel admin.');
  const upstream = await fetch(GEMINI + '/models/gemini-2.5-flash-image:generateContent', {
    method: 'POST', headers: {'content-type': 'application/json', 'x-goog-api-key': key},
    body: JSON.stringify({contents: [{role: 'user', parts: [{text: prompt}]}], generationConfig: {responseModalities: ['IMAGE'], imageConfig: {aspectRatio}}}),
    signal: AbortSignal.timeout(120000)
  });
  const data = await upstream.text();
  if (!upstream.ok) return fail(res, upstream.status, upstreamMessage(data));
  const parsed = JSON.parse(data);
  const image = parsed?.candidates?.[0]?.content?.parts?.find(part => part.inlineData?.data)?.inlineData;
  if (!image || !/^image\/(png|jpeg|webp)$/.test(image.mimeType || '')) return fail(res, 502, 'Model tidak mengembalikan gambar.');
  return json(res, 200, {dataUrl: 'data:' + image.mimeType + ';base64,' + image.data});
}


// Keep Google operation names and file URLs on the server, scoped to the requesting device.
const sharedVideoJobs = new Map();
const videoJobOwner = req => String(req.access?.body?.deviceId || req.access?.body?.hardwareId || '');
function cleanVideoJobs() {
  for (const [id, job] of sharedVideoJobs) if (Date.now() - job.created > 2 * 60 * 60 * 1000) sharedVideoJobs.delete(id);
}
async function sharedVideoStart(req, res) {
  let body;
  try { body = JSON.parse((await readBody(req, 15 * 1024 * 1024)).toString('utf8')); } catch { return fail(res, 400, 'Data permintaan tidak valid atau terlalu besar.'); }
  const prompt = String(body.prompt || '').trim(), ratio = String(body.aspectRatio || '16:9');
  const model = body.model === 'fast' ? 'veo-3.1-fast-generate-preview' : 'veo-3.1-generate-preview';
  const resolution = body.resolution || '720p';
  if (!prompt || prompt.length > 4000 || !['16:9','9:16'].includes(ratio) || !['720p','1080p'].includes(resolution) || (ratio === '9:16' && resolution !== '720p')) return fail(res, 400, 'Deskripsi, rasio, atau resolusi tidak valid.');
  const instance = {prompt};
  if (body.image) {
    const {mimeType,base64} = body.image;
    if (!['image/png','image/jpeg','image/webp'].includes(mimeType) || typeof base64 !== 'string' || !base64 || base64.length > 10 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return fail(res, 400, 'Foto harus JPG, PNG, atau WebP dan maksimal 7 MB.');
    instance.image = {bytesBase64Encoded:base64,mimeType};
  }
  const key = String(readSharedKeys().gemini || CFG.geminiKey || '').trim();
  if (!key) return fail(res, 402, 'API key Gemini bersama belum diatur admin.');
  cleanVideoJobs();
  const owner = videoJobOwner(req);
  if ([...sharedVideoJobs.values()].some(job=>job.owner===owner&&!job.done)) return fail(res, 429, 'Video sebelumnya masih diproses.');
  const pending = crypto.randomBytes(24).toString('hex');
  sharedVideoJobs.set(pending,{owner,created:Date.now(),starting:true});
  try {
    const upstream = await fetch(GEMINI + '/models/' + model + ':predictLongRunning', {method:'POST',headers:{'content-type':'application/json','x-goog-api-key':key},body:JSON.stringify({instances:[instance],parameters:{aspectRatio:ratio,resolution}}),signal:AbortSignal.timeout(60000)});
    const raw = await upstream.text();
    if (!upstream.ok) { sharedVideoJobs.delete(pending); if (upstream.status === 404) return fail(res, 404, 'Model Veo tidak tersedia untuk API key Gemini ini. Periksa akses Veo dan penagihan pada Google AI Studio.'); return fail(res,upstream.status,upstreamMessage(raw)); }
    const data = JSON.parse(raw), name = String(data.name || '');
    if (!new RegExp('^models/veo-3[.]1-(?:fast-)?generate-preview/operations/[A-Za-z0-9_-]+$').test(name)) { sharedVideoJobs.delete(pending); return fail(res,502,'Operasi video tidak dimulai.'); }
    sharedVideoJobs.set(pending,{owner,created:Date.now(),name});
    return json(res,200,{id:pending});
  } catch (error) { sharedVideoJobs.delete(pending); throw error; }
}
function sharedVideoJob(req, id) {
  cleanVideoJobs();
  if (!/^[a-f0-9]{48}$/.test(String(id||''))) return null;
  const job = sharedVideoJobs.get(id);
  return job && job.owner === videoJobOwner(req) && !job.starting ? job : null;
}
async function sharedVideoStatus(req,res,url) {
  const job = sharedVideoJob(req,url.searchParams.get('id'));
  if (!job) return fail(res,404,'Proses video tidak ditemukan atau sudah berakhir.');
  if (job.error) return fail(res,502,job.error);
  if (job.done) return json(res,200,{done:true});
  const key = String(readSharedKeys().gemini || CFG.geminiKey || '').trim();
  if (!key) return fail(res,402,'API key Gemini bersama belum diatur admin.');
  const upstream = await fetch(GEMINI + '/' + job.name,{headers:{'x-goog-api-key':key},signal:AbortSignal.timeout(30000)});
  const raw = await upstream.text();
  if (!upstream.ok) return fail(res,upstream.status,upstreamMessage(raw));
  const data = JSON.parse(raw);
  if (data.error) { job.done = true; job.error = data.error.message || 'Gagal membuat video.'; return fail(res,502,job.error); }
  if (!data.done) return json(res,200,{done:false});
  const reply = data.response?.generateVideoResponse;
  const uri = reply?.generatedSamples?.[0]?.video?.uri || data.response?.generatedVideos?.[0]?.video?.uri;
  if (!uri) { job.done = true; return fail(res,502,reply?.raiMediaFilteredReasons?.join('; ') || 'Video selesai tetapi tidak ada berkas.'); }
  let videoUrl; try { videoUrl = new URL(uri); } catch { job.done=true; return fail(res,502,'Alamat video tidak valid.'); }
  if (videoUrl.protocol !== 'https:' || videoUrl.hostname !== 'generativelanguage.googleapis.com' || videoUrl.username || videoUrl.password || !/^\/v1beta\/files\/[A-Za-z0-9_-]+:download$/.test(videoUrl.pathname)) { job.done=true; return fail(res,502,'Alamat video tidak didukung.'); }
  job.uri = videoUrl.toString(); job.done = true;
  return json(res,200,{done:true});
}
async function sharedVideoFile(req,res,url) {
  const job = sharedVideoJob(req,url.searchParams.get('id'));
  if (!job?.uri) return fail(res,404,'Berkas video belum tersedia.');
  const key = String(readSharedKeys().gemini || CFG.geminiKey || '').trim();
  if (!key) return fail(res,402,'API key Gemini bersama belum diatur admin.');
  let upstream = await fetch(job.uri,{headers:{'x-goog-api-key':key},redirect:'manual',signal:AbortSignal.timeout(120000)});
  if ([301,302,303,307,308].includes(upstream.status)) {
    const location = upstream.headers.get('location'); let target;
    try { target = new URL(location,job.uri); } catch { return fail(res,502,'Pengalihan video tidak valid.'); }
    if (target.protocol !== 'https:' || target.hostname !== 'storage.googleapis.com' || target.username || target.password) return fail(res,502,'Pengalihan video tidak didukung.');
    upstream = await fetch(target,{redirect:'manual',signal:AbortSignal.timeout(120000)});
  }
  if (!upstream.ok) return fail(res,502,'Video gagal diunduh dari Google.');
  const type = upstream.headers.get('content-type') || '';
  if (!type.startsWith('video/') && !type.startsWith('application/octet-stream')) return fail(res,502,'Berkas video tidak valid.');
  res.writeHead(200,{'content-type':'video/mp4','cache-control':'no-store'});
  if (upstream.body) for await (const chunk of upstream.body) { if (!res.write(chunk)) await new Promise(resolve=>res.once('drain',resolve)); }
  res.end();
}

async function voCloneRoute(req, res) {
  const { fields, files } = parseMultipart(await readBody(req), req.headers['content-type']);
  const mode = fields.mode || 'design';
  if (mode === 'clone') return fail(res, 501, 'Voice Clone belum tersedia pada penyedia suara yang terpasang.');
  const text = String(fields.text || '').trim();
  if (!text) return fail(res, 400, 'Teks kosong.');
  const keys = geminiKeys(req);
  if (!keys.length) return fail(res, 402, 'Tambahkan API key Gemini terlebih dahulu.');
  const ref = files.ref;
  const refText = String(fields.refText || '').trim();
  const describe = String(fields.voiceDescription || '').trim();
  let prompt;
  if (mode === 'clone' && ref && ref.data.length)
    prompt = `${refText ? `Contoh ucapan acuan: "${refText}". ` : ''}Tirukan karakter suara pada contoh acuan itu, lalu bacakan: ${text}`;
  else prompt = `Bacakan dengan karakter suara: ${describe || 'natural, hangat, jelas'}. Teks: ${text}`;
  const parts = [{ text: prompt }];
  if (mode === 'clone' && ref && ref.data.length)
    parts.push({ inline_data: { mime_type: ref.type || 'audio/wav', data: ref.data.toString('base64') } });
  let last = 'Tidak ada API key yang dapat digunakan.';
  for (const key of keys) {
    const result = await tryGeminiAudio(key, {
      contents: [{ parts }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Achird' } } } },
    });
    if (result.ok) {
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': result.wav.length, 'cache-control': 'no-store' });
      return res.end(result.wav);
    }
    last = result.message;
  }
  fail(res, 502, last);
}

// --- ElevenLabs -------------------------------------------------------

const ELEVEN = 'https://api.elevenlabs.io/v1';
// Voice IDs created using the shared key are scoped to the requesting device.
const sharedVoiceOwners = new Map();
function sharedVoiceOwner(req) { return crypto.createHash('sha256').update(String(req.access?.body?.deviceId || req.access?.body?.hardwareId || '')).digest('hex'); }
async function removeElevenVoice(key, voiceId) {
  try { const r = await fetch(`${ELEVEN}/voices/${encodeURIComponent(voiceId)}`, {method:'DELETE',headers:{'xi-api-key':key},signal:AbortSignal.timeout(15000)}); return r.ok || r.status === 404; } catch { return false; }
}

function providerKey(req) {
  return String(req.headers['x-provider-key'] || '').trim();
}

async function voiceChangeRoute(req, res) {
  const personalKey = providerKey(req);
  const key = personalKey || String(readSharedKeys().elevenlabs || '').trim();
  if (!key) return fail(res, 402, 'API ElevenLabs belum diatur admin.');
  const { fields, files } = parseMultipart(await readBody(req), req.headers['content-type']);
  if (fields.cleanupVoiceId) {
    const id = String(fields.cleanupVoiceId);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return fail(res,400,'Identitas suara tidak valid.');
    if (!personalKey) { const record=sharedVoiceOwners.get(id); if (!record || record.owner !== sharedVoiceOwner(req)) return fail(res,403,'Suara sementara bukan milik perangkat ini.'); }
    if (!await removeElevenVoice(key,id)) return fail(res,502,'Suara sementara belum dapat dibersihkan.');
    if (!personalKey) sharedVoiceOwners.delete(id);
    return json(res,200,{ok:true});
  }
  const audio = files.audio;
  if (!audio || !audio.data.length) return fail(res, 400, 'audio kosong');
  let voiceId = fields.voiceId;
  let createdHere = false;
  if (!voiceId && !files.reference) return fail(res, 400, 'Suara referensi diperlukan.');
  if (!personalKey && !sharedAllowance(req, res)) return;
  if (!voiceId && files.reference) {
    const form = new FormData();
    form.append('name', `tiruan-${Date.now()}`);
    form.append('files', new Blob([files.reference.data], { type: files.reference.type }), files.reference.filename || 'ref.wav');
    const made = await fetch(`${ELEVEN}/voices/add`, { method: 'POST', headers: { 'xi-api-key': key }, body: form });
    const madeText = await made.text();
    if (!made.ok) return fail(res, made.status === 401 || made.status === 403 ? 401 : 502, `ElevenLabs menolak pembuatan suara (HTTP ${made.status}).`);
    try { voiceId = JSON.parse(madeText).voice_id; } catch { return fail(res,502,'ElevenLabs mengirim respons suara tidak valid.'); }
    if (typeof voiceId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(voiceId)) return fail(res,502,'ElevenLabs tidak memberikan identitas suara yang valid.');
    createdHere = true;
    if (!personalKey) sharedVoiceOwners.set(voiceId,{owner:sharedVoiceOwner(req),created:Date.now()});
  }
  const form = new FormData();
  form.append('audio', new Blob([audio.data], { type: audio.type }), audio.filename || 'audio.wav');
  form.append('model_id', 'eleven_multilingual_sts_v2');
  if (fields.keepVoice === '1') form.append('remove_background_noise', 'false');
  let upstream;
  try { upstream = await fetch(`${ELEVEN}/speech-to-speech/${encodeURIComponent(voiceId)}`, {method:'POST',headers:{'xi-api-key':key},body:form,signal:AbortSignal.timeout(120000)}); }
  catch { if (createdHere && await removeElevenVoice(key,voiceId) && !personalKey) sharedVoiceOwners.delete(voiceId); return fail(res,502,'ElevenLabs tidak dapat dihubungi.'); }
  if (!upstream.ok) {
    if (createdHere && await removeElevenVoice(key,voiceId) && !personalKey) sharedVoiceOwners.delete(voiceId);
    return fail(res, upstream.status === 401 || upstream.status === 403 ? 401 : 502, `ElevenLabs menolak perubahan suara (HTTP ${upstream.status}).`);
  }
  const body = Buffer.from(await upstream.arrayBuffer());
  res.writeHead(200, {
    'content-type': upstream.headers.get('content-type') || 'audio/mpeg',
    'content-length': body.length,
    'x-voice-id': voiceId,
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function voiceCreditsRoute(req, res) {
  const body = await readJson(req);
  const rows = [];
  for (const entry of body.keys || []) {
    const key = String(entry.key || '').trim();
    if (!key) continue;
    const upstream = await fetch(`${ELEVEN}/user/subscription`, { headers: { 'xi-api-key': key } });
    const text = await upstream.text();
    if (!upstream.ok) {
      rows.push({ id: entry.id, ok: false, message: upstreamMessage(text) });
      continue;
    }
    const info = JSON.parse(text);
    const used = info.character_count || 0;
    const limit = info.character_limit || 0;
    rows.push({ id: entry.id, ok: true, used, limit, remaining: Math.max(0, limit - used) });
  }
  const total = rows.reduce((sum, one) => sum + (one.remaining || 0), 0);
  json(res, 200, { keys: rows, total });
}

async function voicePreviewRoute(req, res) {
  const body = await readJson(req);
  const personalKey = providerKey(req);
  const sharedKey = String(readSharedKeys().elevenlabs || '').trim();
  const key = personalKey || sharedKey || CFG.elevenKey || '';
  const text = `Contoh suara untuk ${body.language || 'Indonesia'} ${body.accent || ''}`.trim();
  if (key) {
    if (!personalKey && sharedKey && !sharedAllowance(req, res)) return;
    const upstream = await fetch(`${ELEVEN}/text-to-speech/${encodeURIComponent(body.voice || '21m00Tcm4TlvDq8ikWAM')}`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
    });
    if (upstream.ok) return pipeUpstream(res, upstream);
  }
  const keys = geminiKeys(req);
  for (const gem of keys) {
    const result = await tryGeminiAudio(gem, { contents: [{ parts: [{ text }] }], generationConfig: { responseModalities: ['AUDIO'] } });
    if (result.ok) {
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': result.wav.length });
      return res.end(result.wav);
    }
  }
  fail(res, 402, 'Belum ada key ElevenLabs/Gemini untuk contoh suara.');
}

// --- admin server functions -------------------------------------------

const HASH = {
  suno: '8cd9d62c27967078e8fd3cf60671d27eedf631c5b4c144d042cd17af0bcb7dce',
  login: '89f029f4fc21ed092423cd54f44fb61078423691288a3a89663a6e0973cd86ea',
  logout: 'b778199f0067dc3af0626a35537d9640eabb3a694e5f097e062cd440c74c2c03',
  session: 'de6c17ff3f303443a6e757a43fad4d339c0557719bb7e7298fa4c78a43322642',
  list: '2cad875fd39f06c1f1d6fd523eea0f5da9208bac67ffcce263c8f3a88f17488a',
  create: 'b259d8f7c1567c75ef400307268da4e1676c2abcc80da282e4a48592ab313655',
  action: '810f3ac991e312cba3eb20f0aa4548bb268c689a27aaad581334fbde838a1b8c',
  contact: '4d87f8662dcddb6d5feb26d1328124fad85aa6db50c72579db6be731cb72ab6a',
  stub1: 'c6f3247d83653548571b297caf33f462e892e02d2c87dd1b9b067b2178da181b',
  stub2: 'e8f4e4172f524cfac8d69186344d47d679689fac384986b62c47e9da72e2fc16',
};
const BY_PATH = Object.fromEntries(Object.entries(HASH).map(([name, hash]) => [hash, name]));

function adminToken(req) {
  return cookies(req).bpm_admin || '';
}

function adminOk(req) {
  const token = adminToken(req);
  const seen = store.sessions[token];
  return Boolean(token && seen && seen.expires > now() && seen.user === CFG.adminUser);
}

function publicRow(row) {
  return { ...row, expires_at: iso(row.expires_at), started_at: iso(row.started_at), activated_at: iso(row.activated_at) };
}

// The client posts its arguments through @tanstack/seroval, not plain JSON:
// a node is {t:1,s:"str"} for a string, {t:10,p:{k:[...],v:[...]}} for an
// object. Only the types an argument reaches here decode.
function unserialize(value) {
  if (Array.isArray(value)) return value.map(unserialize);
  if (!value || typeof value !== 'object') return value;
  switch (value.t) {
    case 0:
      return null;
    case 1:
      return value.s ?? '';
    case 2:
      return Number(value.s);
    case 3:
      return Boolean(value.s);
    case 10: {
      const keys = value.p?.k || [];
      const values = value.p?.v || [];
      const out = {};
      keys.forEach((key, index) => {
        out[key] = unserialize(values[index]);
      });
      return out;
    }
    default:
      return value.s !== undefined ? value.s : value;
  }
}

function fnReply(res, value, extra = {}) {
  json(res, 200, { result: value, error: null, context: null }, extra);
}

function fnFail(res, status, message) {
  const text = message && typeof message === 'object' ? message.message || String(message) : message;
  json(res, status, { result: null, error: { message: text }, context: null });
}

async function serverFn(req, res, name) {
  // A body is {t: <args node>}; the arguments ride its `data` member.
  const raw = await readJson(req);
  const args = raw?.t ? unserialize(raw.t) : raw;
  const body = args && typeof args === 'object' && args.data !== undefined ? args.data : args || {};
  req.payload = body;
  if (name === 'suno') {
    let link; try { link = new URL(String(body.url || '')); } catch { return fnFail(res, 400, 'Masukkan tautan lagu Suno yang valid.'); }
    const match = link.hostname.toLowerCase().match(/^(?:www\.)?suno\.com$/) && link.pathname.match(/^\/song\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/?$/i);
    if (link.protocol !== 'https:' || !match) return fnFail(res, 400, 'Gunakan tautan lagu publik https://suno.com/song/...');
    try { const { audio, video, until, ...publicInfo } = await sunoInfo(match[1].toLowerCase()); return fnReply(res, publicInfo); }
    catch (err) { return fnFail(res, 502, err.message || 'Gagal membaca lagu Suno.'); }
  }
  if (name === 'login') {
    const body = req.payload;
    if (body.username !== CFG.adminUser || body.password !== CFG.adminPass) return fnReply(res, { ok: false });
    const token = crypto.randomBytes(24).toString('hex');
    store.sessions[token] = { user: CFG.adminUser, expires: now() + 7 * 86400000 };
    saveStore();
    return fnReply(res, { ok: true }, { 'set-cookie': `bpm_admin=${token}; Path=/; HttpOnly; SameSite=Lax` });
  }
  if (name === 'logout') {
    delete store.sessions[adminToken(req)];
    saveStore();
    return fnReply(res, { ok: true });
  }
  if (name === 'session') return fnReply(res, { admin: adminOk(req) });

  if (!adminOk(req)) return fnFail(res, 401, { message: 'Sesi admin berakhir. Masuk lagi.' });

  if (name === 'list') {
    return fnReply(res, {
      licenses: store.licenses.map(publicRow),
      trials: store.trials.map(publicRow),
      updatedAt: new Date().toISOString(),
    });
  }

  if (name === 'create') {
    const body = req.payload;
    let code = String(body.code || '').replace(/\D/g, '').slice(0, 6);
    if (code.length !== 6) code = code6();
    while (store.licenses.some((row) => row.code === code)) code = code6();
    const durationDays = body.durationDays == null ? 30 : Number(body.durationDays);
    if (!Number.isInteger(durationDays) || durationDays < 0 || durationDays > 36500) return fnReply(res, { ok: false, message: 'Masa aktif tidak valid.' });
    store.licenses.push({
      id: crypto.randomUUID(),
      code,
      duration_days: durationDays,
      label: body.label || null,
      owner_name: body.ownerName || null,
      whatsapp: body.whatsapp || null,
      device_type: body.deviceType || null,
      created_at: new Date().toISOString(),
      revoked: false,
    });
    saveStore();
    return fnReply(res, { ok: true, code });
  }

  if (name === 'action') {
    const body = req.payload;
    const row = store.licenses.find((one) => one.id === body.id);
    if (!row) return fnReply(res, { ok: false, message: 'Lisensi tidak ditemukan.' });
    switch (body.action) {
      case 'revoke':
        revokeLicenseSessions(row.id);
        row.revoked = true;
        break;
      case 'restore':
        row.revoked = false;
        break;
      case 'extend': {
        const days = body.durationDays == null ? 30 : Number(body.durationDays);
        if (!Number.isInteger(days) || days <= 0 || days > 36500) return fnReply(res, { ok: false, message: 'Jumlah hari tidak valid.' });
        if (Number(row.duration_days) === 0 && !row.expires_at)
          return fnReply(res, { ok: false, message: 'Lisensi permanen tidak perlu diperpanjang.' });
        row.revoked = false;
        row.expires_at = Math.max(row.expires_at || now(), now()) + days * 86400000;
        break;
      }
      case 'reset':
      case 'reset-device':
        revokeLicenseSessions(row.id);
        for (const field of ['device_id', 'hardware_id', 'device_lock', 'legacy_hardware_id', 'device_model', 'device_info', 'ip', 'alt_ids'])
          delete row[field];
        break;
      case 'delete':
        revokeLicenseSessions(row.id);
        store.licenses = store.licenses.filter((one) => one !== row);
        break;
      default:
        return fnReply(res, { ok: false, message: `aksi tidak dikenal: ${body.action}` });
    }
    saveStore();
    return fnReply(res, { ok: true });
  }

  if (name === 'contact') {
    const body = req.payload;
    const row = store.licenses.find((one) => one.id === body.id);
    if (!row) return fnReply(res, { ok: false, message: 'Lisensi tidak ditemukan.' });
    for (const [from, to] of [
      ['ownerName', 'owner_name'],
      ['whatsapp', 'whatsapp'],
      ['deviceType', 'device_type'],
    ])
      if (body[from] !== undefined) row[to] = body[from];
    saveStore();
    return fnReply(res, { ok: true });
  }

  fnReply(res, { ok: true });
}

// --- Supabase shim (only auth.getSession needs at all) ----------------

function supabaseShim(req, res, url) {
  if (url.pathname.includes('/auth/v1/user')) return json(res, 401, { message: 'no session' });
  if (url.pathname.includes('/auth/v1/token')) return json(res, 400, { error: 'invalid_grant', error_description: 'no session' });
  json(res, 200, {});
}

// --- static -----------------------------------------------------------

async function serveStatic(req, res, url) {
  const raw = decodeURIComponent(url.pathname);
  // These ride at the site's own root, not under /bangpay/: the page asks for them by bare path.
  if (raw === '/~flock.js') return sendFile(req, res, path.join(SITE, 'flock.js'));
  if (raw.startsWith('/__l5e/')) return sendFile(req, res, path.join(SITE, '__l5e', raw.slice('/__l5e/'.length)));
  const rest = raw.replace(/^\/bangalimin\/?/, '');
  let file = path.join(SITE, rest || 'index.html');
  if (!file.startsWith(SITE)) return fail(res, 403, 'di luar folder');
  let stat = await fsp.stat(file).catch(() => null);
  if (stat?.isDirectory()) {
    file = path.join(file, 'index.html');
    stat = await fsp.stat(file).catch(() => null);
  }
  if (!stat) {
    // SPA fallback is for navigations only: a missing .js/.css/font is a 404,
    // never the index page wearing that file's content-type.
    if (path.extname(rest)) return fail(res, 404, 'not found');
    file = path.join(SITE, 'index.html');
    stat = await fsp.stat(file).catch(() => null);
    if (!stat) return fail(res, 404, 'not found');
  }
  return sendFile(req, res, file, stat);
}

function sendFile(req, res, file, known) {
  return fsp.stat(file).catch(() => null).then(stat => {
  if (!stat || !stat.isFile()) return fail(res, 404, 'not found');
  const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const immutable = file.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(200, {
    'content-type': type,
    'content-length': stat.size,
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
  });
}

// --- dispatch ---------------------------------------------------------

const mcpIssuer=process.env.MCP_TEST_ISSUER||'https://studio.bangalimin.com';
const mcpResource=mcpIssuer+'/bangalimin/api/mcp';
const mcpClient='https://chatgpt.com/oauth/client.json',mcpRedirect='https://chatgpt.com/connector_platform_oauth_redirect';
const voiceOutput=createVoiceOutput({origin:mcpIssuer});
let oauthHttp=null,mcpHttp=null,songHttp=null,songService=null;
const coverStorage=createCoverStorage({dataDir:DATA});
try {
  const mcpLicense=createLicenseOAuth({getStore:()=>store});
  try{songService=createSongService({dataDir:DATA});songHttp=createSongHttp({service:songService,resolveSession:mcpLicense.resolveSession,readJson,json,issuer:mcpIssuer,coverStorage})}catch{console.error('Song Maker MCP initialization failed')}
  const mcpGrants=createGrantStore({filename:path.join(DATA,'mcp-grants-bangalimin.sqlite'),resource:mcpResource,clientId:mcpClient,redirectUri:mcpRedirect,isActive:mcpLicense.isActive});
  oauthHttp=createOAuthHttp({store:mcpGrants,issuer:mcpIssuer,resource:mcpResource,clientId:mcpClient,redirectUri:mcpRedirect,resolveSession:mcpLicense.resolveSession});
  const mcpHandlers={...(songHttp?.handlers||{}),...createMergeAudio({socketPath:process.env.MCP_AUDIO_SOCKET||path.join(DATA,'mcp-audio/audio.sock'),readJson,json}),...createSpeechHandlers({audioHandlers:createAudioHandlers({socketPath:process.env.MCP_AUDIO_SOCKET||path.join(DATA,'mcp-audio/audio.sock'),readJson,json}),providerSpeech,readJson,json}),...createAudioHandlers({socketPath:process.env.MCP_AUDIO_SOCKET||path.join(DATA,'mcp-audio/audio.sock'),readJson,json}),...createMetadataHandlers({readJson,json}),...createFeatureHandlers({port:PORT,readJson,json,sunoInfo}),'/api/river-generate':generateRiverLyrics,'/api/river-lyrics':polishRiverLyrics,'/api/youtube-analyze':youtubeAnalyze,'/api/mcp/vo-tts':async(req,res)=>{if(!sharedAllowance(req,res))return;await voTtsRoute(req,res)},'/api/vo-gen-status':(_req,res)=>json(res,200,{configured:Boolean(String(readSharedKeys().gemini||CFG.geminiKey||'').trim())})};
  mcpHttp=createMcpProtected({grantStore:mcpGrants,publishAudio:voiceOutput.publish,publishFile:voiceOutput.publishFile,resourceMetadataUrl:mcpIssuer+'/bangalimin/api/mcp/resource-metadata',handlers:mcpHandlers});
} catch { console.error('MCP initialization failed; Studio remains available.'); }
const gpuPolicyStore=createGpuPolicyStore(path.join(DATA,'gpu-render-policy.json'));
let gpuSystem = null;
let higgsfieldHttp = null;
try {
  const vault = await createFileVault(path.join(DATA, 'higgsfield-admin'));
  const connection = createAdminConnection(vault);
  higgsfieldHttp = createAdminHttp({connection, isAdmin:adminOk, sessionToken:adminToken, probeGpu:createGpuCapabilities({connection}), getGpuPolicy:()=>gpuPolicyStore.read()});
  void createGpuSystem({dataDir:DATA,connection,readJson,policyStore:gpuPolicyStore,resolveLicense:req=>{const acc=accessOf(req);if(!acc.ok||acc.status!=='license')return null;const row=licenseForSession(req,acc.body);return row?{id:row.id,active:true,tier:row.tier}:null}}).then(value=>{gpuSystem=value}).catch(()=>console.error('GPU beta initialization failed.'));
} catch { console.error('Higgsfield account setup unavailable.'); }
const tierHttp=createTierHttp({isAdmin:adminOk,getLicenses:()=>store.licenses,readJson,json,save:()=>{clearTimeout(saveTimer);fs.mkdirSync(DATA,{recursive:true});const tmp=STORE+'.tier-'+crypto.randomBytes(8).toString('hex');try{fs.writeFileSync(tmp,JSON.stringify(store,null,1),{mode:0o600,flag:'wx'});fs.renameSync(tmp,STORE)}finally{try{fs.unlinkSync(tmp)}catch{}}}});
let secureSongProxy=null;
try { secureSongProxy=createSongProxy({dataDir:DATA,principal:req=>{const access=req.access;if(!access?.ok)return null;const row=access.status==='license'?licenseForSession(req,access.body):trialFor(access.body);return row?.id?access.status+':'+row.id:null}}); }
catch { console.error('Secure song proxy initialization failed; song proxy disabled.'); }
async function safeKieV1(req,res,url){
 if(!secureSongProxy)return fail(res,503,'Proxy lagu belum tersedia.');
 if(!['GET','POST'].includes(req.method))return fail(res,405,'Metode tidak didukung.');
 let data={};try{if(req.method==='POST'){const raw=await boundedBody(req);data=raw.length?JSON.parse(raw.toString('utf8')):{}}}catch(error){return fail(res,error instanceof ProxyError?error.status:400,error instanceof ProxyError?error.message:'Isi permintaan tidak valid.')}
 const key=req.headers['x-api-key']||String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
 const raw=Buffer.from(JSON.stringify({url:'https://api.kie.ai'+url.pathname.replace(/^\/bangalimin\/api/,'/api')+url.search,method:req.method,apiKey:key,body:data}));
 const proxyReq=Readable.from([raw]);proxyReq.headers={'content-length':String(raw.length)};proxyReq.access=req.access;
 return secureSongProxy(proxyReq,res);
}
const callbackRates=new Map();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || HOST}`);
  const route = url.pathname.replace(/^\/bangalimin/, '') || '/';
  try {
    if (url.pathname === '/bangalimin/api/gpu-transfer') { if(!gpuSystem)return fail(res,503,'GPU belum tersedia.'); return await gpuSystem.transfer(req,res); }
    if (url.pathname.startsWith('/bangalimin/api/gpu/')) { if(!gpuSystem)return fail(res,503,'GPU belum tersedia.'); return await gpuSystem.api(req,res); }
    if (url.pathname.startsWith('/bangalimin/api/higgsfield/')) { if (!higgsfieldHttp) return fail(res, 503, 'Sambungan Higgsfield belum tersedia.'); if (await higgsfieldHttp(req,res)) return; }
    if (url.pathname === '/bangalimin/api/mcp') { if (!mcpHttp) return fail(res,503,'MCP belum tersedia'); return await mcpHttp(req,res); }
    if (url.pathname.startsWith('/bangalimin/api/mcp/') || url.pathname === '/.well-known/oauth-authorization-server') { if (!oauthHttp) return fail(res,503,'MCP belum tersedia'); if (await oauthHttp(req,res)) return; }
    if (songHttp && await songHttp.page(req,res,url)) return;
    if ((req.method === 'GET' || req.method === 'HEAD') && route === '/api/public/mcp-voice') return voiceOutput.handle(req,res,url);
    if (route === '/api/public/song-callback') {
      if(req.method!=='POST')return fail(res,405,'Metode tidak didukung.');
      const token=url.searchParams.get('token');if(!/^[A-Za-z0-9_-]{32}$/.test(token||''))return fail(res,404,'Tugas callback tidak ditemukan.');
      const ip=req.socket.remoteAddress||'unknown',now=Date.now(),entry=callbackRates.get(ip);if(entry&&now-entry.start<60000){if(++entry.count>300)return fail(res,429,'Terlalu banyak callback.')}else{callbackRates.set(ip,{start:now,count:1});if(callbackRates.size>1000)for(const [key,value] of callbackRates)if(now-value.start>=60000)callbackRates.delete(key)}
      let payload;try{payload=JSON.parse((await boundedBody(req)).toString('utf8'))}catch(e){return fail(res,e instanceof ProxyError?e.status:400,'Callback tidak valid.')}
      const accepted=Boolean(secureSongProxy?.callback(token,payload)||songService?.callback(token,payload));
      return accepted?json(res,200,{ok:true}):fail(res,404,'Tugas callback tidak ditemukan.');
    }
    if (req.method === 'POST' && route === '/api/public/access') return await accessRoute(req, res);
    if (route === '/api/admin/license-tier') return await tierHttp(req,res);
    if (route === '/api/admin/provider-keys') return await adminProviderKeys(req,res);
    if (req.method === 'POST' && route === '/api/youtube-analyze') return await gate(youtubeAnalyze)(req,res);
    if (req.method === 'POST' && route === '/api/river-generate') return await gate(generateRiverLyrics)(req,res);
    if ((req.method==='GET'||req.method==='HEAD') && route==='/api/public/mcp-cover-file') return await coverStorage.serve(req,res,url);
    if (req.method === 'POST' && route === '/api/public/song-upload') return await gate((req, res) => uploadSongAudio(req, res, url))(req, res);
    if ((req.method === 'GET' || req.method === 'HEAD') && route === '/api/public/song-file') return await getSongAudio(req, res, url);
    if (route === '/api/public/quran') return await quranRoute(req, res, url);
    if (route === '/api/public/song-download') return await downloadRoute(req, res, url);
    if (route === '/api/public/suno-media') return await sunoMediaRoute(req, res, url);
    if (route.startsWith('/api/v1/')) return await gate((req,res)=>safeKieV1(req,res,url))(req,res);
    if (req.method === 'POST' && route === '/api/song-proxy') return await gate((req,res)=>secureSongProxy?secureSongProxy(req,res):fail(res,503,'Proxy lagu belum tersedia.'))(req, res);
    if (req.method === 'POST' && route === '/api/transcribe') return await gate(transcribeRoute)(req, res);
    if (req.method === 'POST' && route === '/api/river-lyrics') return await gate(polishRiverLyrics)(req, res);
    if (req.method === 'POST' && route === '/api/provider-speech') return await gate((req, res) => providerSpeech(req, res, url))(req, res);
    if (req.method === 'POST' && route === '/api/ai-video-shared') return await gate(sharedVideoStart)(req,res);
    if (req.method === 'GET' && route === '/api/ai-video-status') return await gate((req,res)=>sharedVideoStatus(req,res,url))(req,res);
    if (req.method === 'GET' && route === '/api/ai-video-file') return await gate((req,res)=>sharedVideoFile(req,res,url))(req,res);
    if (req.method === 'POST' && route === '/api/ai-image-shared') return await gate(sharedImageRoute)(req, res);
    if (req.method === 'GET' && route === '/api/vo-gen-status') return await gate((req,res) => json(res,200,{configured:Boolean(String(readSharedKeys().gemini || CFG.geminiKey || '').trim())}))(req,res);
    if (req.method === 'POST' && route === '/api/vo-gen-check') return await gate(voiceCheckRoute)(req, res);
    if (req.method === 'POST' && route === '/api/vo-gen-tts') return await gate(voTtsRoute)(req, res);
    if (req.method === 'POST' && route === '/api/vo-gen-clone') return await gate(voCloneRoute)(req, res);
    if (req.method === 'GET' && route === '/api/voice-shared-status') return await gate((req,res)=>json(res,200,{configured:Boolean(String(readSharedKeys().elevenlabs||'').trim())}))(req,res);
    if (req.method === 'POST' && route === '/api/voice-change') return await gate(voiceChangeRoute)(req, res);
    if (req.method === 'POST' && route === '/api/voice-credits') return await gate(voiceCreditsRoute)(req, res);
    if (req.method === 'POST' && route === '/api/voice-preview') return await gate(voicePreviewRoute)(req, res);
    if (route.startsWith('/_serverFn/')) return await serverFn(req, res, BY_PATH[route.slice('/_serverFn/'.length)] || 'stub');
    if (route.startsWith('/sb/')) return supabaseShim(req, res, url);
    if (route === '/~flock.js') return await serveStatic(req, res, url);
    if (route.startsWith('/__l5e/')) {
      if (route.endsWith('.js')) return await serveStatic(req, res, url);
      return json(res, 200, {});
    }
    if (route.startsWith('/~api/')) return json(res, 200, {});
    if (route === '/api/health') return json(res, 200, { ok: true, uptime: process.uptime() });
    return await serveStatic(req, res, url);
  } catch (error) {
    if (!res.headersSent) fail(res, 500, String(error?.message || error));
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`bangalimin backend on http://${HOST}:${PORT}`);
});
