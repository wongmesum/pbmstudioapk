const ENDPOINT='https://mcp.higgsfield.ai/mcp';
function decode(text){
  try{return JSON.parse(text)}catch{const line=text.split('\n').find(s=>s.startsWith('data:'));if(!line)throw Error('Invalid MCP response');return JSON.parse(line.slice(5))}
}
export function createGpuCapabilities({connection,fetchImpl=fetch}) {
  async function query(credentials){
    const base={authorization:`Bearer ${credentials.accessToken}`,'content-type':'application/json',accept:'application/json, text/event-stream'};
    async function send(data,session){
      const response=await fetchImpl(ENDPOINT,{method:'POST',headers:{...base,...(session?{'mcp-session-id':session}:{})},body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(20000)});
      if(response.status===401)return {unauthorized:true};
      if(!response.ok)throw Error('Higgsfield unavailable');
      const dataOut=decode(await response.text());
      if(dataOut.error)throw Error('Higgsfield MCP error');
      return {data:dataOut,session:response.headers.get('mcp-session-id')};
    }
    const init=await send({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'studio-bangalimin',version:'1.0'}}});
    if(init.unauthorized)return init;
    if(!init.data?.result?.protocolVersion)throw Error('MCP initialization failed');
    const listing=await send({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'gpu_list_gpus',arguments:{}}},init.session);
    if(listing.unauthorized)return listing;
    if(listing.data?.result?.isError)throw Error('GPU list unavailable');
    let data=listing.data?.result?.structuredContent;
    if(!data){const content=listing.data?.result?.content?.find(x=>x.type==='text')?.text;data=JSON.parse(content)}
    if(!Array.isArray(data?.gpus))throw Error('Invalid GPU list');
    return {available:true,gpus:data.gpus.filter(x=>x.selectable===true&&typeof x.gpu_type==='string'&&typeof x.credits_per_gpu_hour==='number'&&Number.isFinite(x.credits_per_gpu_hour)&&x.credits_per_gpu_hour>=0).slice(0,30).map(x=>({name:x.gpu_type,creditsPerHour:x.credits_per_gpu_hour}))};
  }
  return async function probe(){
    let credentials=await connection.validCredentials();
    if(!credentials)return {available:false,reason:'not_connected'};
    let result=await query(credentials);
    if(result.unauthorized){credentials=await connection.validCredentials({forceRefresh:true});if(!credentials)throw Error('Connection missing');result=await query(credentials)}
    if(result.unauthorized)throw Error('Connection expired');
    return result;
  };
}
