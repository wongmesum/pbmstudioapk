// Development adapter; requires a trusted live-license resolver and HTTPS proxy.
import crypto from 'node:crypto';

const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const cookie=(req,name)=>String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1)||'';
async function body(req){let out='';for await(const chunk of req){out+=chunk;if(out.length>16384)throw Error('too large')}return new URLSearchParams(out)}
export function createOAuthHttp({store,issuer,resource,clientId,redirectUri,resolveSession,alternate}){
  if(typeof resolveSession!=='function'||!issuer.startsWith('https://')||!resource.startsWith('https://'))throw Error('Invalid configuration');
  const csrfCookie='studio_mcp_csrf',base='/bangalimin/api/mcp',authorize=issuer+base+'/authorize',token=issuer+base+'/token';
  const send=(res,status,data)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(data))};
  const consentError=(res,status,message)=>{res.writeHead(status,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"});res.end(`<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sambungan belum selesai</title><main><h1>Sambungan belum selesai</h1><p>${message}</p><p>Kembali ke ChatGPT dan mulai proses hubungkan lagi. Pastikan Studio Bangalimin sudah dibuka dengan lisensi aktif pada browser yang sama.</p></main></html>`)};
  const validParams=p=>p.get('client_id')===clientId&&p.get('redirect_uri')===redirectUri&&(p.get('resource')===resource || (alternate && p.get('resource')===alternate.resource))&&p.get('response_type')==='code'&&p.get('code_challenge_method')==='S256'&&/^[A-Za-z0-9_-]{43}$/.test(p.get('code_challenge')||'')&&(!p.has('scope')||p.get('scope')==='studio:use')&&(!p.has('state')||p.get('state').length<=2048);
  const readOnce=p=>[...new Set(p.keys())].every(k=>p.getAll(k).length===1);
  return async function handle(req,res){
    const url=new URL(req.url,issuer),p=url.searchParams;
    if(req.method==='GET'&&url.pathname===base+'/resource-metadata'){send(res,200,{resource,authorization_servers:[issuer],scopes_supported:['studio:use']});return true}
    if(req.method==='GET'&&(url.pathname===base+'/authorization-server'||url.pathname==='/.well-known/oauth-authorization-server')){send(res,200,{issuer,authorization_endpoint:authorize,token_endpoint:token,authorization_response_iss_parameter_supported:true,client_id_metadata_document_supported:true,response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],token_endpoint_auth_methods_supported:['none'],code_challenge_methods_supported:['S256'],scopes_supported:['studio:use']});return true}
    if(req.method==='GET'&&url.pathname===base+'/authorize'){
      if(!readOnce(p)||!validParams(p)){send(res,400,{error:'invalid_request'});return true}
      const csrf=crypto.randomBytes(32).toString('base64url'),nonce=crypto.randomBytes(18).toString('base64');
      const hidden=[...p].map(([k,v])=>`<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
      res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'origin','content-security-policy':`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; form-action 'self' https://chatgpt.com; base-uri 'none'; frame-ancestors 'none'`,'set-cookie':`${csrfCookie}=${csrf}; Path=${base}; Secure; HttpOnly; SameSite=Lax; Max-Age=300`});
      res.end(`<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Hubungkan ChatGPT</title><body><main><h1>Hubungkan ChatGPT ke Studio Bangalimin</h1><p>ChatGPT akan dapat menggunakan fitur Studio sesuai lisensi Anda. Penggunaan layanan AI dapat mengurangi kuota.</p><p>Pastikan Anda sudah membuka Studio dengan lisensi aktif pada perangkat ini.</p><form method="post" action="${base}/authorize">${hidden}<input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="deviceId" id="device"><button type="submit">Izinkan ChatGPT</button></form><script nonce="${nonce}">try{document.getElementById('device').value=localStorage.getItem('bangalimin.device.id')||localStorage.getItem('bangpay.device.id')||''}catch{}const form=document.querySelector('form'),button=form.querySelector('button');form.addEventListener('submit',()=>{button.disabled=true;button.textContent='Menghubungkan…'});</script></main></body></html>`);return true;
    }
    if(req.method==='POST'&&url.pathname===base+'/authorize'){
      if(req.headers.origin!==issuer||!String(req.headers['content-type']||'').toLowerCase().startsWith('application/x-www-form-urlencoded')){consentError(res,403,'Permintaan tidak dapat diverifikasi.');return true}
      let input;try{input=await body(req)}catch{send(res,400,{error:'invalid_request'});return true}
      const supplied=input.get('csrf')||'',stored=cookie(req,csrfCookie);if(!readOnce(input)||!validParams(input)||!stored||supplied!==stored||!/^[A-Za-z0-9_-]{43}$/.test(stored)){consentError(res,403,'Halaman persetujuan sudah kedaluwarsa atau telah digunakan.');return true}
      const deviceId=input.get('deviceId')||'';if(!/^[0-9a-f]{32,128}$/.test(deviceId)){consentError(res,401,'Perangkat dengan lisensi aktif belum dikenali.');return true}
      const subject=await resolveSession(req,deviceId);if(!subject){consentError(res,401,'Sesi lisensi belum aktif pada browser ini.');return true}
      let code;try{const target=input.get('resource'),selected=target===resource?store:alternate?.store;code=selected.issue({clientId,redirectUri,resource:target,challenge:input.get('code_challenge'),subject})}catch{consentError(res,401,'Sesi lisensi tidak dapat diverifikasi.');return true}
      const next=new URL(redirectUri);next.searchParams.set('code',code);next.searchParams.set('iss',issuer);if(input.has('state'))next.searchParams.set('state',input.get('state'));
      res.writeHead(303,{'location':next.href,'cache-control':'no-store','referrer-policy':'no-referrer','set-cookie':`${csrfCookie}=; Path=${base}; Secure; HttpOnly; SameSite=Lax; Max-Age=0`});res.end();return true;
    }
    if(req.method==='POST'&&url.pathname===base+'/token'){
      if(!String(req.headers['content-type']||'').toLowerCase().startsWith('application/x-www-form-urlencoded')){send(res,400,{error:'invalid_request'});return true}
      let input;try{input=await body(req);if(!readOnce(input))throw Error()}catch{send(res,400,{error:'invalid_request'});return true}
      try{let result;const target=input.get('resource'),selected=target===resource?store:target===alternate?.resource?alternate.store:null;if(!selected)throw Error();if(input.get('grant_type')==='authorization_code')result=selected.exchange({code:input.get('code'),verifier:input.get('code_verifier'),clientId:input.get('client_id'),redirectUri:input.get('redirect_uri'),resource:input.get('resource')});else if(input.get('grant_type')==='refresh_token')result=selected.refresh({refreshToken:input.get('refresh_token'),clientId:input.get('client_id'),resource:input.get('resource')});else throw Error();send(res,200,result)}catch{send(res,400,{error:'invalid_grant'})}return true;
    }
    return false;
  };
}
