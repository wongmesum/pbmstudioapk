import {test} from 'node:test';
import assert from 'node:assert/strict';
import {HiggsfieldRentalProvider} from './higgsfield-rental-provider.mjs';
import {TransferCapabilities} from './transfer-capabilities.mjs';
import {RenderJobs} from './render-jobs.mjs';
const jobId='a2289430-3eac-4ab0-a731-480131d89747',sessionId='b2289430-3eac-4ab0-a731-480131d89747',projectId='c2289430-3eac-4ab0-a731-480131d89747';
test('rental requests a bounded rate and executes only a generated worker',async()=>{
  const calls=[];const provider=new HiggsfieldRentalProvider({call:async(name,args)=>{calls.push({name,args});if(name==='gpu_rent')return {session_id:sessionId};if(name==='gpu_rental')return {status:'working'};if(name==='gpu_rental_exec')return {exit_code:0,stdout:args.command.includes('.exit')?'EXIT=0':'STARTED'};if(name==='gpu_rental_stop')return {status:'ended',billing:{credits_spent:.5}}},storage:{describe:async()=>({ready:true,assets:[{id:'asset-1',file:'audio-1.wav'}]}),outputReady:async()=>true},capabilities:new TransferCapabilities(),sleep:async()=>{}});
  const cap=provider.quote().reserveCredits;
  assert.equal(cap,4339);
  assert.equal(provider.quote().providerEnforcedCap,false);
  await assert.rejects(provider.start({jobId,idempotencyKey:jobId,maxCredits:cap-1}));
  assert.equal((await provider.start({jobId,idempotencyKey:jobId,maxCredits:cap})).sessionId,sessionId);
  assert.equal((await provider.execute({jobId,owner:'owner',projectId,sessionId})).artifact,jobId);
  assert.deepEqual(await provider.stop({sessionId}),{stopped:true,actualCredits:50});
  const rent=calls.find(x=>x.name==='gpu_rent');assert.equal(rent.args.kind,'desktop');assert.equal(rent.args.max_credits_per_hour,71);assert.equal(rent.args.auto_pause_minutes,5);
  assert.match(calls.find(x=>x.name==='gpu_rental_exec').args.command,/timeout --signal=TERM --kill-after=10 1800/);
  assert.equal(provider.capabilities.entries.size,0);
});
test('GPU result is rejected if the private output was not received',async()=>{
  const provider=new HiggsfieldRentalProvider({call:async(name,args)=>name==='gpu_rental'?{status:'working'}:{exit_code:0,stdout:args.command.includes('.exit')?'EXIT=0':'STARTED'},storage:{describe:async()=>({ready:true,assets:[{id:'asset-1',file:'audio-1.wav'}]}),outputReady:async()=>false},capabilities:new TransferCapabilities(),sleep:async()=>{}});
  await assert.rejects(provider.execute({jobId,owner:'owner',projectId,sessionId}));
  assert.equal(provider.capabilities.entries.size,0);
});
test('strict credit policy blocks rental before any paid call',()=>{
  let calls=0;
  const provider=new HiggsfieldRentalProvider({call:async()=>{calls++},storage:{},capabilities:new TransferCapabilities(),sleep:async()=>{}});
  const jobs=new RenderJobs(':memory:',{provider});
  try{
    assert.throws(()=>jobs.enqueue({owner:'owner',license:{active:true,tier:'ultimate_pro'},period:'2026-11',projectId,durationSeconds:1,quote:provider.quote(),limits:{enabled:true,perJob:7100,perUser:7100,total:7100,maxDuration:60}}),/belum menjamin/);
    assert.equal(calls,0);
  }finally{jobs.close()}
});
