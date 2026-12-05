const ENDPOINT='https://mcp.higgsfield.ai/mcp';
const allowed=new Set(['gpu_rent','gpu_rental','gpu_rental_exec','gpu_rental_stop']);
function parse(text){try{return JSON.parse(text)}catch{const line=text.split('\n').find(x=>x.startsWith('data:'));if(!line)throw Error('Respons MCP tidak valid.');return JSON.parse(line.slice(5))}}
export function createGpuMcpClient({connection,fetchImpl=fetch}){
  if(typeof connection?.validCredentials!=='function'||typeof fetchImpl!=='function')throw Error('Sambungan GPU tidak tersedia.');
  async function once(name,args,credentials){
    const headers={authorization:`Bearer ${credentials.accessToken}`,'content-type':'application/json',accept:'application/json, text/event-stream'};
    const send=async(body,session)=>{
      const response=await fetchImpl(ENDPOINT,{method:'POST',headers:{...headers,...(session?{'mcp-session-id':session}:{})},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(105000)});
      if(response.status===401)return {unauthorized:true};
      if(!response.ok)throw Error('Layanan GPU tidak dapat dihubungi.');
      const bodyOut=parse(await response.text());if(bodyOut?.error)throw Error('Permintaan GPU gagal.');
      return {data:bodyOut,session:response.headers.get('mcp-session-id')};
    };
    const init=await send({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'studio-bangalimin',version:'1.0'}}});
    if(init.unauthorized)return init;
    if(!init.data?.result?.protocolVersion)throw Error('Sambungan GPU tidak valid.');
    const response=await send({jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:args}},init.session);
    if(response.unauthorized)return response;
    const result=response.data?.result;if(result?.isError)throw Error('Layanan menolak permintaan GPU.');
    let value=result?.structuredContent;
    if(!value){const text=result?.content?.find(x=>x.type==='text')?.text;try{value=JSON.parse(text)}catch{throw Error('Respons GPU tidak valid.')}}
    if(!value||typeof value!=='object')throw Error('Respons GPU tidak valid.');return {value};
  }
  return async function call(name,args){
    if(!allowed.has(name)||!args||typeof args!=='object')throw Error('Perintah GPU tidak diizinkan.');
    let credential=await connection.validCredentials();if(!credential?.accessToken)throw Error('Akun Higgsfield belum terhubung.');
    let result=await once(name,args,credential);
    if(result.unauthorized){credential=await connection.validCredentials({forceRefresh:true});if(!credential?.accessToken)throw Error('Akun Higgsfield belum terhubung.');result=await once(name,args,credential)}
    if(result.unauthorized)throw Error('Sesi Higgsfield kedaluwarsa.');return result.value;
  };
}
