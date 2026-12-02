'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createModelScheduler}=require('../model_scheduler');

test('local model scheduler serializes generations, prioritizes interactive inference, then resumes deferred work',async()=>{
 const order=[];let startedResolve,backgroundAttempts=0;
 const started=new Promise(resolve=>{startedResolve=resolve;});
 const adapter={
  chat:async(messages,{signal}={})=>{
   const label=messages[0].content;order.push(label);
   if(label==='background'&&backgroundAttempts++===0){startedResolve();return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}
   return {content:label};
  },
  chatStream:async()=>'',embedTexts:async()=>[]
 };
 const scheduler=createModelScheduler(adapter);
 const background=scheduler.withPriority('background',()=>scheduler.chat([{role:'user',content:'background'}]));
 await started;
 const interactive=scheduler.chat([{role:'user',content:'interactive'}]);
 assert.deepEqual(await interactive,{content:'interactive'});
 assert.deepEqual(await background,{content:'background'});
 assert.deepEqual(order,['background','interactive','background']);
 assert.deepEqual(scheduler.status(),{busy:false,queued:0,activePriority:null});
});

test('caller cancellation removes queued local model work before inference starts',async()=>{
 let release;const gate=new Promise(resolve=>{release=resolve;});const started=[];
 const adapter={chat:async(messages)=>{started.push(messages[0].content);if(messages[0].content==='first')await gate;return {content:'ok'};},chatStream:async()=>'',embedTexts:async()=>[]};
 const scheduler=createModelScheduler(adapter);
 const first=scheduler.chat([{role:'user',content:'first'}]);
 while(!started.length)await new Promise(resolve=>setImmediate(resolve));
 const controller=new AbortController();const queued=scheduler.chat([{role:'user',content:'queued'}],{signal:controller.signal});controller.abort();
 await assert.rejects(queued);assert.deepEqual(started,['first']);release();await first;
});

test('caller cancellation settles a background task after it was preempted and requeued',async()=>{
 let interactiveStarted,releaseInteractive;const started=new Promise(resolve=>{interactiveStarted=resolve;});
 const gate=new Promise(resolve=>{releaseInteractive=resolve;});const order=[];let backgroundAttempts=0;
 const adapter={
  chat:async(messages,{signal}={})=>{
   const label=messages[0].content;order.push(label);
   if(label==='background'&&backgroundAttempts++===0)return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
   if(label==='interactive'){interactiveStarted();await gate;}
   return {content:label};
  },
  chatStream:async()=>'',embedTexts:async()=>[]
 };
 const scheduler=createModelScheduler(adapter);const controller=new AbortController();
 const background=scheduler.withPriority('background',()=>scheduler.chat([{role:'user',content:'background'}],{signal:controller.signal}));
 await new Promise(resolve=>setImmediate(resolve));
 const interactive=scheduler.chat([{role:'user',content:'interactive'}]);
 await started;
 assert.equal(scheduler.status().queued,1);
 controller.abort(Object.assign(new Error('cancelled while requeued'),{name:'AbortError'}));
 await assert.rejects(background,/cancelled while requeued/);
 releaseInteractive();await interactive;
 assert.deepEqual(order,['background','interactive']);
 assert.deepEqual(scheduler.status(),{busy:false,queued:0,activePriority:null});
});

test('caller cancellation wins when an active adapter resolves after ignoring abort',async()=>{
 let startedResolve,release;const started=new Promise(resolve=>{startedResolve=resolve;});
 const gate=new Promise(resolve=>{release=resolve;});
 const scheduler=createModelScheduler({
  chat:async(_messages)=>{startedResolve();await gate;return {content:'late result'};},
  chatStream:async()=>'',embedTexts:async()=>[]
 });
 const controller=new AbortController();
 const result=scheduler.chat([{role:'user',content:'active'}],{signal:controller.signal});
 await started;controller.abort(Object.assign(new Error('cancelled active'),{name:'AbortError'}));
 release();await assert.rejects(result,/cancelled active/);
 assert.deepEqual(scheduler.status(),{busy:false,queued:0,activePriority:null});
});

test('scheduled non-chat model work shares the inference lane and yields to interactive chat',async()=>{
 let backgroundStarted;const started=new Promise(resolve=>{backgroundStarted=resolve;});
 const order=[];let attempts=0;
 const scheduler=createModelScheduler({
  chat:async(messages)=>{order.push(messages[0].content);return {content:'chat'};},
  chatStream:async()=>'',embedTexts:async()=>[]
 });
 const background=scheduler.schedule(async({signal})=>{
  order.push('media');
  if(attempts++===0){backgroundStarted();await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}
  return 'media complete';
 },{priority:'background'});
 await started;
 const interactive=scheduler.chat([{role:'user',content:'interactive'}]);
 assert.deepEqual(await interactive,{content:'chat'});
 assert.equal(await background,'media complete');
 assert.deepEqual(order,['media','interactive','media']);
 assert.deepEqual(scheduler.status(),{busy:false,queued:0,activePriority:null});
});
