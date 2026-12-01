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
