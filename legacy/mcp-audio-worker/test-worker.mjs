import http from 'node:http';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const socketPath=process.env.MCP_TEST_SOCKET,source=process.env.MCP_TEST_AUDIO;
if(!socketPath||!source)throw Error('Atur MCP_TEST_SOCKET dan MCP_TEST_AUDIO untuk berkas WAV uji berdurasi minimal satu detik.');
const audio=await readFile(source);
async function call(path,body,method='POST'){return new Promise((resolve,reject)=>{const req=http.request({socketPath,path,method,headers:{'content-length':body.length}},res=>{let chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>resolve({status:res.statusCode,type:res.headers['content-type'],data:Buffer.concat(chunks)}))});req.on('error',reject);req.end(body)})}
assert.equal((await call('/health',Buffer.alloc(0),'GET')).status,200);
const one=await call('/process?awal=0&akhir=1&volume=0.5',audio);assert.equal(one.status,200);assert.equal(one.type,'audio/mpeg');assert.ok(one.data.length>1000);
const trimmed=await call('/process?awal=0.2&akhir=0.7&volume=1&fade_masuk=0.1&fade_keluar=0.1',audio);assert.equal(trimmed.status,200);assert.ok(trimmed.data.length>1000);
const mp3=await call('/process?awal=0.1&akhir=0.6&volume=1',one.data);assert.equal(mp3.status,200);assert.ok(mp3.data.length>1000);
const prefix=Buffer.alloc(4);prefix.writeUInt32BE(audio.length);const mixed=await call('/mix?v1=1&v2=1&offset=0',Buffer.concat([prefix,audio,audio]));assert.equal(mixed.status,200);assert.ok(mixed.data.length>1000);
assert.equal((await call('/process?awal=0&akhir=1',Buffer.from('bad'))).status,400);
if(process.env.MCP_TEST_SHORT_AUDIO)assert.equal((await call('/process?awal=2&akhir=3',audio)).status,422);
if(process.env.MCP_TEST_OUTPUT)await writeFile(process.env.MCP_TEST_OUTPUT,trimmed.data);
console.log('PASS: WAV, MP3, pemotongan, fade, pencampuran, dan input tidak valid.');

