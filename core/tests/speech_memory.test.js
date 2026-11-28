'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os'),path=require('node:path');
const {createSpeechMemory,FILE}=require('../speech_memory');
async function fixture(fn){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'ben-speech-'));
 try{await fn(root,createSpeechMemory(root));}finally{await fs.rm(root,{recursive:true,force:true});}
}
test('no unconfirmed writes, no file created on lookup',()=>fixture(async(root,s)=>{
 assert.equal(await s.lookup('ben mách'),null);
 await assert.rejects(s.confirm({heard:'ben mách',correct:'Benchmark'}),/confirmation/);
 await assert.rejects(fs.stat(path.join(root,'memory',FILE)),{code:'ENOENT'});
}));
test('confirmed exact alias survives restart without embedding or model',()=>fixture(async(root,s)=>{
 assert.deepEqual(await s.confirm({heard:'ben mách',correct:'Benchmark',confirmed:true}),{status:'saved',replacement:'Benchmark'});
 assert.equal(await s.lookup(' BEN  MÁCH '),'Benchmark');
 assert.equal(await s.lookup('ben match'),null);
 const restarted=createSpeechMemory(root);
 assert.equal(await restarted.lookup('ben mách'),'Benchmark');
 assert.deepEqual(await restarted.hotwords(),['Benchmark']);
}));
test('duplicates are not written again, conflicting confirmation requires clarification',()=>fixture(async(root,s)=>{
 const row={heard:'ben mách',correct:'Benchmark',confirmed:true};
 await Promise.all([s.confirm(row),s.confirm(row)]);
 assert.equal((await fs.readFile(path.join(root,'memory',FILE),'utf8')).trim().split('\n').length,1);
 assert.equal((await s.confirm({...row,correct:'Ben Match'})).status,'ambiguous');
 assert.equal(await s.lookup(row.heard),null);
 assert.equal((await s.suggest(row.heard)).length,2);
}));
test('candidate index returns near matches, never auto-confirms guesses',()=>fixture(async(root,s)=>{
 await s.confirm({heard:'đata',correct:'Database',confirmed:true});
 await s.confirm({heard:'mốc',correct:'Microphone',confirmed:true});
 assert.equal((await s.suggest('databse'))[0].text,'Database');
 assert.equal(await s.lookup('databse'),null);
 assert.deepEqual(await s.suggest('zzzzzz'),[]);
}));
test('malformed persisted data fails closed',()=>fixture(async(root,s)=>{
 await fs.mkdir(path.join(root,'memory'));
 await fs.writeFile(path.join(root,'memory',FILE),'{bad json');
 await assert.rejects(s.lookup('x'));
 await assert.rejects(s.confirm({heard:'x',correct:'y',confirmed:true}));
}));
