import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loopRenderPlan} from './loop-render-plan.mjs';
import {makeLoopRenderScript} from './loop-render-script.mjs';
const video={visual:'video-1.mp4',audio:'audio-2.wav',duration:10,width:1280,height:720,fps:30};
test('repeats video and separate audio for the requested duration using NVENC',()=>{
 const {args}=loopRenderPlan(video);
 assert.equal(args.filter(x=>x==='-stream_loop').length,2);
 assert.ok(args.includes('h264_nvenc'));assert.equal(args[args.indexOf('-t')+1],'10');
 assert.equal(args[args.indexOf('-map')+1],'0:v:0');assert.ok(args.includes('1:a:0'));
});
test('creates a fixed private transfer script and rejects mismatched assets',()=>{
 const t='a'.repeat(43),payload={jobId:'a2289430-3eac-4ab0-a731-480131d89747',assets:[{file:'video-1.mp4',token:t},{file:'audio-2.wav',token:t}],resultToken:t,loop:video};
 const script=makeLoopRenderScript(payload);assert.match(script,/h264_nvenc/);assert.match(script,/trap cleanup EXIT/);assert.ok(!script.includes('?token='));
 assert.throws(()=>makeLoopRenderScript({...payload,assets:[{file:'video-2.mp4',token:t}]}));
});
test('loops a still image and supports silent video',()=>{
 const {args}=loopRenderPlan({...video,visual:'image-1.png',audio:null});
 assert.ok(args.includes('-loop'));assert.ok(args.includes('-an'));assert.ok(!args.includes('-stream_loop'));
});
test('rejects unsafe filenames, invalid lengths and outputs larger than the transport',()=>{
 for(const invalid of [{visual:'../run.sh'},{audio:'audio-1.wav;whoami'},{duration:0},{duration:3601},{width:1},{duration:3600}])assert.throws(()=>loopRenderPlan({...video,...invalid}));
});
