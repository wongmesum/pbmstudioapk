import { createCipheriv, createDecipheriv, randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { beginAuthorization, discover, CLIENT_ID, CALLBACK, RESOURCE } from './higgsfield-oauth.mjs';

const sessionDigest = token => createHash('sha256').update(token).digest('hex');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// This component is not a route. Caller must verify the admin session and CSRF
// protection on all actions, keep the key outside the application/public files,
// store encrypted records in private durable storage, and enforce a single writer.
export function createAdminConnection({ key, save, load, remove, fetchImpl = fetch, now = Date.now }) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new TypeError('A 32-byte encryption key is required');
  if (![save, load, remove, fetchImpl, now].every(x => typeof x === 'function')) throw new TypeError('Missing connection dependency');
  const pending = new Map();
  let revision = 0, refreshInFlight = null;
  let writeTail=Promise.resolve();
  const queueWrite=fn=>{const next=writeTail.then(fn);writeTail=next.catch(()=>{});return next};
  const encrypt = data => {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from('studio-higgsfield-admin-v1'));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    return JSON.stringify({ v: 1, iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'), ciphertext: ciphertext.toString('base64url') });
  };
  const decrypt = value => {
    const data = JSON.parse(value);
    if (data.v !== 1) throw new Error('Unsupported connection record');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(data.iv, 'base64url'));
    decipher.setAAD(Buffer.from('studio-higgsfield-admin-v1'));
    decipher.setAuthTag(Buffer.from(data.tag, 'base64url'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data.ciphertext, 'base64url')), decipher.final()]).toString('utf8'));
  };
  const requireSession = session => { if (typeof session !== 'string' || session.length < 32) throw new Error('Admin session required'); };
  return {
    metadata: () => ({ client_id: CLIENT_ID, client_name: 'Studio Bangalimin', client_uri: 'https://studio.bangalimin.com/', redirect_uris: [CALLBACK], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }),
    async begin(session) {
      requireSession(session);
      const metadata = await discover(fetchImpl), flow = beginAuthorization(metadata.authorizationEndpoint);
      for (const [state, entry] of pending) if (entry.expires <= now()) pending.delete(state);
      pending.set(flow.state, { verifier: flow.verifier, session: sessionDigest(session), expires: now() + 5 * 60_000, tokenEndpoint: metadata.tokenEndpoint });
      return flow.authorizationUrl;
    },
    async finish(session, { state, code, issuer }) {
      requireSession(session);
      if (typeof state !== 'string' || state.length > 128 || typeof code !== 'string' || !code || code.length > 4096) throw new Error('Invalid OAuth response');
      const entry = pending.get(state);
      pending.delete(state); // Fail closed: a callback is single use even when invalid.
      if (!entry || entry.expires <= now() || !same(entry.session, sessionDigest(session))) throw new Error('Expired or invalid authorization');
      if (issuer !== 'https://higgsfield.ai/_clerk') throw new Error('Invalid authorization issuer');
      const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: CLIENT_ID, redirect_uri: CALLBACK, resource: RESOURCE, code, code_verifier: entry.verifier });
      const response = await fetchImpl(entry.tokenEndpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body, redirect: 'error' });
      if (!response.ok) throw new Error('Higgsfield authorization failed');
      const token = await response.json();
      if (typeof token.access_token !== 'string' || !token.access_token || token.token_type?.toLowerCase() !== 'bearer') throw new Error('Invalid Higgsfield token response');
      const version=++revision;
      await queueWrite(async()=>{if(version!==revision)throw new Error('Higgsfield connection changed');await save(encrypt({ accessToken: token.access_token, refreshToken: token.refresh_token || null, expiresAt: token.expires_in ? now() + token.expires_in * 1000 : null }))});
      return { saved: true };
    },
    async status() { const value = await load(); return { saved: Boolean(value) }; },
    async disconnect() { revision++; await queueWrite(remove); },
    // Only a trusted server-side MCP adapter may call this. Never return tokens to a browser.
    async readCredentials() { const value = await load(); return value ? decrypt(value) : null; },
    async validCredentials({forceRefresh=false}={}) {
      const stored=await load();
      if (!stored) return null;
      const current=decrypt(stored);
      if (!forceRefresh && (!current.expiresAt || current.expiresAt>now()+60_000)) return current;
      if (!current.refreshToken) throw new Error('Higgsfield session expired; reconnect required');
      if (refreshInFlight) return refreshInFlight;
      const version=revision;
      refreshInFlight=(async()=>{
        const metadata=await discover(fetchImpl);
        const body=new URLSearchParams({grant_type:'refresh_token',client_id:CLIENT_ID,resource:RESOURCE,refresh_token:current.refreshToken});
        const response=await fetchImpl(metadata.tokenEndpoint,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',accept:'application/json'},body,redirect:'error'});
        if (!response.ok) throw new Error('Higgsfield session refresh failed');
        const token=await response.json();
        if (typeof token.access_token!=='string'||!token.access_token||token.token_type?.toLowerCase()!=='bearer') throw new Error('Invalid Higgsfield refresh response');
        const next={accessToken:token.access_token,refreshToken:token.refresh_token||current.refreshToken,expiresAt:token.expires_in?now()+token.expires_in*1000:null};
        await queueWrite(async()=>{if(version!==revision)throw new Error('Higgsfield connection changed during refresh');await save(encrypt(next))});
        return next;
      })();
      try { return await refreshInFlight; } finally { refreshInFlight=null; }
    }
  };
}
