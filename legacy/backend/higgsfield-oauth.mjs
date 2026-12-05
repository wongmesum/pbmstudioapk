import { createHash, randomBytes } from 'node:crypto';

export const RESOURCE = 'https://mcp.higgsfield.ai/mcp';
export const ISSUER = 'https://higgsfield.ai/_clerk';
export const CLIENT_ID = 'https://studio.bangalimin.com/bangalimin/api/higgsfield/client-metadata.json';
export const CALLBACK = 'https://studio.bangalimin.com/bangalimin/api/higgsfield/oauth/callback';

export function clientMetadata() {
  return { client_id: CLIENT_ID, client_name: 'Studio Bangalimin', client_uri: 'https://studio.bangalimin.com/', redirect_uris: [CALLBACK], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
}

export async function discover(fetchImpl = fetch) {
  const get = async url => {
    const response = await fetchImpl(url, { headers: { accept: 'application/json' }, redirect: 'error' });
    if (!response.ok) throw new Error(`Discovery failed: HTTP ${response.status}`);
    return response.json();
  };
  const resource = await get('https://mcp.higgsfield.ai/.well-known/oauth-protected-resource/mcp');
  if (resource.resource !== RESOURCE || !resource.authorization_servers?.includes(ISSUER)) throw new Error('Unexpected protected resource metadata');
  const auth = await get(`${ISSUER}/.well-known/oauth-authorization-server`);
  if (auth.issuer !== ISSUER || !auth.client_id_metadata_document_supported || !auth.code_challenge_methods_supported?.includes('S256')) throw new Error('Unsupported authorization server');
  for (const key of ['authorization_endpoint', 'token_endpoint']) {
    const url = new URL(auth[key]);
    if (url.origin !== 'https://higgsfield.ai' || !url.pathname.startsWith('/_clerk/oauth/')) throw new Error(`Unexpected ${key}`);
  }
  return { authorizationEndpoint: auth.authorization_endpoint, tokenEndpoint: auth.token_endpoint };
}

// The caller must keep state and verifier server-side, bind both to an authenticated
// Studio user, enforce a short expiry and consume them once. This module does not
// implement storage or expose a live OAuth route.
export function beginAuthorization(authorizationEndpoint) {
  const url = new URL(authorizationEndpoint);
  if (url.origin !== 'https://higgsfield.ai' || !url.pathname.startsWith('/_clerk/oauth/')) throw new Error('Unexpected authorization endpoint');
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const params = { response_type: 'code', client_id: CLIENT_ID, redirect_uri: CALLBACK, resource: RESOURCE, scope: 'openid email offline_access', state, code_challenge: challenge, code_challenge_method: 'S256' };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return { authorizationUrl: url.href, state, verifier };
}
