'use strict';
const {test,mock}=require('node:test');
const assert=require('node:assert/strict');
const Bridge=require('../bridge');
test('bridge forwards allowlisted logs only',()=>{const b=new Bridge();const seen=[];const m=mock.method(console,'log',x=>seen.push(x));try{b.handleLine('[COMPUTER EXECUTE] open_note');b.handleLine('[WINDOW FOCUS] notepad.exe OK');b.handleLine('[VISION MODEL DIAGNOSTIC] {"contentChars":0}');b.handleLine('private unrelated text');assert.deepEqual(seen,['[COMPUTER EXECUTE] open_note','[WINDOW FOCUS] notepad.exe OK','[VISION MODEL DIAGNOSTIC] {"contentChars":0}']);}finally{m.mock.restore();}});
test('informational MCP stderr does not mark a live Core as failed',()=>{const b=new Bridge();b.captureStderr(Buffer.from('Secure MCP Filesystem Server running on stdio'));assert.equal(b.lastError,'');b.ready=true;b.child={};b.died(new Error('Core process exited.'));assert.equal(b.ready,false);assert.equal(b.lastError,'Core process exited.');});
test('bridge carries stream intent through the local core protocol and cancels the request',async()=>{
 const writes=[];const b=new Bridge();b.ready=true;b.child={stdin:{write:value=>writes.push(value)}};
 const job=b.submit({text:'synthetic stream request',stream:true,onChunk:()=>{}});
 assert.deepEqual(JSON.parse(writes[0].replace(/^@@REQ@@ /,'')),{id:job.id,text:'synthetic stream request',voice:false,stream:true});
 assert.equal(b.cancel(job.id),true);await assert.rejects(job.promise,{code:'CANCELLED'});
 assert.match(writes[1],/^@@CANCEL@@ /);
});
test('bridge carries bounded media descriptors through the same cancellable request lane',async()=>{
 const writes=[];const b=new Bridge();b.ready=true;b.child={stdin:{write:value=>writes.push(value)}};
 const job=b.submitMedia({path:'C:\\Temp\\ben-media-uploads\\upload-1\\input.media',mimeType:'image/png',question:'Describe this holdout.',onChunk:()=>{}});
 const frame=JSON.parse(writes[0].replace(/^@@MEDIA@@ /,''));
 assert.deepEqual(frame,{id:job.id,question:'Describe this holdout.',path:'C:\\Temp\\ben-media-uploads\\upload-1\\input.media',mimeType:'image/png',stream:true});
 assert.equal(job.timeoutMs,300000);
 assert.equal(b.cancel(job.id),true);await assert.rejects(job.promise,{code:'CANCELLED'});
 assert.match(writes[1],/^@@CANCEL@@ /);
});
test('bridge marks background web work and stores only bounded read evidence for it',async()=>{
 const writes=[];const b=new Bridge();b.ready=true;b.child={stdin:{write:value=>writes.push(value)}};
 const job=b.submit({text:'Search the web for an official article',priority:'background',background:true});
 job.promise.catch(()=>{});
 try{
  assert.deepEqual(JSON.parse(writes[0].replace(/^@@REQ@@ /,'')),{id:job.id,text:'Search the web for an official article',voice:false,stream:false,background:true});
  b.handleLine('@@JARVIS_EVIDENCE@@ '+JSON.stringify({id:job.id,item:{tool:'web_fetch',category:'web',readOnly:true,result:'verified source'}}));
  b.handleLine('@@JARVIS_EVIDENCE@@ '+JSON.stringify({id:job.id,item:{tool:'write_file',category:'general',readOnly:false,result:'must not be emitted'}}));
  assert.deepEqual(job.evidence,[{tool:'web_fetch',category:'web',readOnly:true,result:'verified source'}]);
 }finally{b.cancel(job.id);}
 await assert.rejects(job.promise,{code:'CANCELLED'});
});
test('interactive bridge request preempts the active turn and runs before queued work',async()=>{
 const writes=[];const b=new Bridge();b.ready=true;b.child={stdin:{write:value=>writes.push(value)}};
 const active=b.submit({text:'long synthetic task'});
 const queued=b.submit({text:'normal queued task'});
 const urgent=b.submit({text:'interactive replacement',priority:'interactive',interrupt:true,stream:true});
 await assert.rejects(active.promise,{code:'CANCELLED'});
 assert.match(writes[1],/^@@CANCEL@@ /);
 assert.deepEqual(JSON.parse(writes[2].replace(/^@@REQ@@ /,'')),{id:urgent.id,text:'interactive replacement',voice:false,stream:true});
 assert.equal(b.inFlight,urgent);
 b.cancel(queued.id);b.cancel(urgent.id);
 await assert.rejects(queued.promise,{code:'CANCELLED'});await assert.rejects(urgent.promise,{code:'CANCELLED'});
});
test('new interactive request replaces stale interactive work before the core is ready',async()=>{
 const writes=[];const b=new Bridge();b.child={stdin:{write:value=>writes.push(value)}};
 const stale=b.submit({text:'stale interactive request',priority:'interactive',stream:true});
 const current=b.submit({text:'current interactive request',priority:'interactive',interrupt:true,stream:true});
 await assert.rejects(stale.promise,{code:'CANCELLED'});
 b.ready=true;b.pump();
 assert.equal(writes.length,1);
 assert.deepEqual(JSON.parse(writes[0].replace(/^@@REQ@@ /,'')),{id:current.id,text:'current interactive request',voice:false,stream:true});
 b.cancel(current.id);await assert.rejects(current.promise,{code:'CANCELLED'});
});
test('bridge forwards deferred memory proposal notices after the original request is complete',()=>{
 const b=new Bridge(),seen=[];b.on('notice',value=>seen.push(value));
 b.handleLine('@@JARVIS_NOTICE@@ '+JSON.stringify({id:'request-1',text:'synthetic proposal'}));
 assert.deepEqual(seen,[{id:'request-1',text:'synthetic proposal'}]);
});
