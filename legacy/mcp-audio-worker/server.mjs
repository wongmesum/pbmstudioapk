import http from 'node:http';
import fs from 'node:fs';
import {spawn} from 'node:child_process';

const socket=process.env.AUDIO_SOCKET||'/run/mcp/audio.sock',limit=12*1024*1024;
let busy=false;
const fail=(res,status,message)=>{if(!res.headersSent)res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({message}))};
const decimal=(x,min,max)=>{if(typeof x!=='string'||!/^\d+(?:\.\d{1,3})?$/.test(x))return null;const n=Number(x);return Number.isFinite(n)&&n>=min&&n<=max?n:null};
function audioFormat(input){if(input.length>=12&&input.toString('ascii',0,4)==='RIFF'&&input.toString('ascii',8,12)==='WAVE')return 'wav';if(input.length>=4&&(input.toString('ascii',0,3)==='ID3'||(input[0]===255&&(input[1]&224)===224)))return 'mp3';return null}
async function mergeAudio(req,res,mode='merge',vol1=1,vol2=1,offset=0){
  if(busy)return fail(res,429,'Pengolah audio sedang sibuk.');busy=true;
  try{let size=0,chunks=[];for await(const chunk of req){size+=chunk.length;if(size>2*limit+4)throw Error('oversize');chunks.push(chunk)}const body=Buffer.concat(chunks);if(body.length<12)throw Error('bad input');const firstLength=body.readUInt32BE(0);if(firstLength===0||firstLength>limit||body.length-4-firstLength<=0||body.length-4-firstLength>limit)throw Error('bad input');const one=body.subarray(4,4+firstLength),two=body.subarray(4+firstLength),f1=audioFormat(one),f2=audioFormat(two);if(!f1||!f2)throw Error('bad format');
    const chain=mode==='mix'?`[0:a:0]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol1}[a];[1:a:0]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol2},adelay=${Math.round(offset*1000)}:all=1[b];[a][b]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95[out]`:'[0:a:0]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a];[1:a:0]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[b];[a][b]concat=n=2:v=0:a=1[out]';
    const args=['-hide_banner','-loglevel','error','-nostdin','-protocol_whitelist','pipe','-threads','1','-f',f1,'-i','pipe:3','-f',f2,'-i','pipe:4','-filter_complex',chain,'-map','[out]','-t','120','-map_metadata','-1','-c:a','libmp3lame','-b:a','128k','-f','mp3','pipe:1'];
    const result=await new Promise((resolve,reject)=>{const child=spawn('ffmpeg',args,{stdio:['ignore','pipe','pipe','pipe','pipe']}),out=[];let length=0,done=false;const finish=(err,value)=>{if(done)return;done=true;clearTimeout(timer);err?reject(err):resolve(value)};const timer=setTimeout(()=>{child.kill('SIGKILL');finish(Error('timeout'))},45000);child.stdout.on('data',part=>{length+=part.length;if(length>limit){child.kill('SIGKILL');finish(Error('oversize'))}else out.push(part)});child.stderr.resume();child.on('error',e=>finish(e));child.on('close',code=>code===0&&length>0?finish(null,Buffer.concat(out)):finish(Error('process failed')));for(const stream of [child.stdio[3],child.stdio[4]])stream.on('error',()=>{});child.stdio[3].end(one);child.stdio[4].end(two)});res.writeHead(200,{'content-type':'audio/mpeg','content-length':result.length,'cache-control':'no-store'});res.end(result);
  }catch{fail(res,422,'Audio tidak dapat digabungkan. Gunakan MP3 atau WAV yang valid.')}finally{busy=false}
}
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(req.method==='GET'&&url.pathname==='/health'){res.writeHead(200,{'content-type':'application/json'});res.end('{"ok":true}');return}
  if(req.method==='POST'&&url.pathname==='/merge'&&!url.search)return await mergeAudio(req,res);
  if(req.method==='POST'&&url.pathname==='/mix'){const p=url.searchParams;if([...p.keys()].some(k=>!['v1','v2','offset'].includes(k))||[...new Set(p.keys())].some(k=>p.getAll(k).length!==1))return fail(res,400,'Pengaturan tidak valid.');const v1=decimal(p.get('v1')??'1',0,2),v2=decimal(p.get('v2')??'1',0,2),offset=decimal(p.get('offset')??'0',0,119);if(v1===null||v2===null||offset===null)return fail(res,400,'Volume atau waktu mulai tidak valid.');return await mergeAudio(req,res,'mix',v1,v2,offset)}
  if(req.method!=='POST'||url.pathname!=='/process'){fail(res,404,'Tidak ditemukan.');return}
  if(busy){fail(res,429,'Pengolah audio sedang sibuk.');return}
  const p=url.searchParams;if([...p.keys()].some(k=>!['awal','akhir','volume','fade_masuk','fade_keluar','kecepatan','bass','treble','kompresi','gema'].includes(k))||[...new Set(p.keys())].some(k=>p.getAll(k).length!==1)){fail(res,400,'Pengaturan tidak valid.');return}
  const start=decimal(p.get('awal'),0,3600),end=decimal(p.get('akhir'),0,3720),volume=decimal(p.get('volume')??'1',0,2),fadeIn=decimal(p.get('fade_masuk')??'0',0,30),fadeOut=decimal(p.get('fade_keluar')??'0',0,30);
  const speed=decimal(p.get('kecepatan')??'1',0.5,2),gain=x=>{if(typeof x!=='string'||! /^-?\d+(?:\.\d{1,3})?$/.test(x))return null;let n=Number(x);return Number.isFinite(n)&&n>=-12&&n<=12?n:null},bass=gain(p.get('bass')??'0'),treble=gain(p.get('treble')??'0'),compression=decimal(p.get('kompresi')??'0',0,1),echo=decimal(p.get('gema')??'0',0,1);
  if([start,end,volume,fadeIn,fadeOut,speed,bass,treble,compression,echo].includes(null)||end<=start||end-start>120||(end-start)/speed>120||fadeIn>(end-start)/speed||fadeOut>(end-start)/speed){fail(res,400,'Rentang atau efek audio tidak valid.');return}
  busy=true;
  try{
    const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)throw Error('oversize');chunks.push(chunk)}const input=Buffer.concat(chunks);
    let format=audioFormat(input);if(!format){fail(res,400,'Gunakan audio MP3 atau WAV.');return}
    const duration=end-start,outputDuration=duration/speed,filters=[`atrim=start=${start}:duration=${duration}`,'asetpts=PTS-STARTPTS',`volume=${volume}`,`atempo=${speed}`,`bass=g=${bass}`,`treble=g=${treble}`];if(compression>0)filters.push(`acompressor=threshold=0.125:ratio=${(1+compression*5).toFixed(3)}:attack=20:release=250`);if(echo>0){const tap=n=>Math.max(0.001,echo*n).toFixed(3);filters.push(`aecho=0.8:0.8:65|120|190:${tap(0.28)}|${tap(0.18)}|${tap(0.10)}`)}if(fadeIn>0)filters.push(`afade=t=in:st=0:d=${fadeIn}`);if(fadeOut>0)filters.push(`afade=t=out:st=${(outputDuration-fadeOut).toFixed(3)}:d=${fadeOut}`);
    const args=['-hide_banner','-loglevel','error','-nostdin','-protocol_whitelist','pipe','-threads','1','-f',format,'-i','pipe:0','-t',String(outputDuration),'-vn','-map','0:a:0','-map_metadata','-1','-af',filters.join(','),'-c:a','libmp3lame','-b:a','128k','-f','mp3','pipe:1'];
    const result=await new Promise((resolve,reject)=>{const child=spawn('ffmpeg',args,{stdio:['pipe','pipe','pipe']}),out=[];let length=0,done=false;const finish=(error,data)=>{if(done)return;done=true;clearTimeout(timer);error?reject(error):resolve(data)};const timer=setTimeout(()=>{child.kill('SIGKILL');finish(Error('timeout'))},45000);child.stdout.on('data',part=>{length+=part.length;if(length>limit){child.kill('SIGKILL');finish(Error('oversize'))}else out.push(part)});child.stderr.resume();child.on('error',e=>finish(e));child.on('close',code=>code===0&&length>0?finish(null,Buffer.concat(out)):finish(Error('process failed')));child.stdin.on('error',()=>{});child.stdin.end(input)});
    if(result.length<100)throw Error('empty audio');
    res.writeHead(200,{'content-type':'audio/mpeg','content-length':result.length,'cache-control':'no-store'});res.end(result);
  }catch{fail(res,422,'Audio tidak dapat diproses. Periksa format dan durasinya.')}
  finally{busy=false}
});
try{fs.unlinkSync(socket)}catch(error){if(error.code!=='ENOENT')throw error}
server.listen(socket,()=>fs.chmodSync(socket,0o600));
server.requestTimeout=60000;server.headersTimeout=65000;

