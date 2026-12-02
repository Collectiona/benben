'use strict';
const {test,mock}=require('node:test');
const assert=require('node:assert/strict');
const {createConfig}=require('../../config/runtime');
const {createVisionRuntime}=require('../vision_runtime');

const base=createConfig(__dirname,{});
const media=Buffer.from([0x89,0x50,0x4e,0x47]);
function response(body,status=200){return {ok:status>=200&&status<300,status,json:async()=>body,text:async()=>JSON.stringify(body)};}
function completion(){return response({model:'vision-test',choices:[{message:{role:'assistant',content:'A synthetic violet square.'},finish_reason:'stop'}]});}

test('vision runtime discovers capability, loads only when needed, serializes inference and unloads only its own instance',async t=>{
 const management=[],requests=[];
 const api=async(url,options={})=>{
  management.push({url:new URL(url).pathname,method:options.method||'GET',body:options.body?JSON.parse(options.body):null});
  if(new URL(url).pathname==='/api/v1/models')return response({models:[{key:'vision-test',type:'llm',capabilities:{vision:true},loaded_instances:[]}]});
  if(new URL(url).pathname==='/api/v1/models/load')return response({instance_id:'owned-vision-instance'});
  if(new URL(url).pathname==='/api/v1/models/unload')return response({instance_id:'owned-vision-instance'});
  throw Error('Unexpected management request '+url);
 };
 const original=globalThis.fetch;
 globalThis.fetch=async(url,options={})=>{requests.push(JSON.parse(options.body));return completion();};
 t.after(()=>{globalThis.fetch=original;});
 let scheduledPriority='';
 const runtime=createVisionRuntime({config:{...base,chatUrl:'http://127.0.0.1:1234/v1/chat/completions'},modelKey:'',schedule:(callback,options)=>{scheduledPriority=options.priority;return callback({signal:options.signal});},fetchImpl:api});
 const result=await runtime.analyze({buffer:media,mimeType:'image/png',question:'What can be seen?'});
 assert.equal(result.text,'A synthetic violet square.');
 assert.equal(result.modality,'image');
 assert.ok(Number.isFinite(result.timings.modelMs));
 assert.equal(scheduledPriority,'background');
 assert.deepEqual(management.map(row=>row.url),['/api/v1/models','/api/v1/models/load','/api/v1/models/unload']);
 assert.equal(management[1].body.model,'vision-test');
 assert.equal(management[2].body.instance_id,'owned-vision-instance');
 assert.equal(requests[0].model,'owned-vision-instance');
 assert.equal(requests[0].tools,undefined);
});

test('vision runtime never unloads an instance that was already loaded by the owner',async t=>{
 const management=[],requests=[];
 const api=async(url,options={})=>{
  management.push(new URL(url).pathname);
  if(new URL(url).pathname==='/api/v1/models')return response({models:[{key:'vision-test',type:'llm',capabilities:{vision:true},loaded_instances:[{id:'owner-instance'}]}]});
  throw Error('Unexpected model lifecycle request '+url);
 };
 const original=globalThis.fetch;
 globalThis.fetch=async(_url,options={})=>{requests.push(JSON.parse(options.body));return completion();};
 t.after(()=>{globalThis.fetch=original;});
 const runtime=createVisionRuntime({config:{...base,chatUrl:'http://127.0.0.1:1234/v1/chat/completions'},schedule:(callback,options)=>callback({signal:options.signal}),fetchImpl:api});
 await runtime.analyze({buffer:media,mimeType:'image/png',question:'Describe this.'});
 assert.deepEqual(management,['/api/v1/models']);
 assert.equal(requests[0].model,'owner-instance');
});

test('vision runtime fails closed when LM Studio has no vision-capable model',async()=>{
 const calls=[];
 const runtime=createVisionRuntime({config:{...base,chatUrl:'http://127.0.0.1:1234/v1/chat/completions'},schedule:fn=>fn({signal:new AbortController().signal}),fetchImpl:async url=>{calls.push(url);return response({models:[{key:'text-only',type:'llm',capabilities:{vision:false},loaded_instances:[]}]});}});
 await assert.rejects(runtime.analyze({buffer:media,mimeType:'image/png',question:'Describe this.'}),/No local model currently declares vision support/);
 assert.equal(calls.length,1);
});

test('vision runtime chooses native reasoning-off protocol only when live capability declares it',async t=>{
 const original=globalThis.fetch;let nativeRequest=null;
 globalThis.fetch=async(url,options={})=>{
  nativeRequest={url:String(url),body:JSON.parse(options.body)};
  const rows=[{type:'reasoning.delta',content:'hidden'},{type:'message.delta',content:'A blue circle.'},{type:'chat.end',result:{finish_reason:'stop',stats:{}}}];
  return {ok:true,body:new ReadableStream({start(controller){for(const item of rows)controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(item)}\n\n`));controller.close();}})};
 };
 t.after(()=>{globalThis.fetch=original;});
 const api=async url=>new URL(url).pathname==='/api/v1/models'?response({models:[{key:'vision-test',type:'llm',capabilities:{vision:true,reasoning:{allowed_options:['on','off']}},loaded_instances:[{id:'vision-instance'}]}]}):response({},404);
 const runtime=createVisionRuntime({config:{...base,chatUrl:'http://127.0.0.1:1234/v1/chat/completions'},schedule:(fn,options)=>fn({signal:options.signal}),fetchImpl:api});
 const chunks=[];const result=await runtime.analyze({buffer:media,mimeType:'image/png',question:'Describe.',onChunk:text=>chunks.push(text)});
 assert.equal(result.text,'A blue circle.');assert.deepEqual(chunks,['A blue circle.']);
 assert.equal(nativeRequest.url,'http://127.0.0.1:1234/api/v1/chat');assert.equal(nativeRequest.body.reasoning,'off');
});

test('vision runtime records privacy-safe diagnostics when native model has no visible answer',async t=>{
 const originalFetch=globalThis.fetch,oldDebug=process.env.JARVIS_DEBUG,logs=[];
 process.env.JARVIS_DEBUG='1';
 const log=mock.method(console,'log',(...args)=>logs.push(args));
 globalThis.fetch=async()=>new Response(`data: ${JSON.stringify({type:'chat.end',result:{finish_reason:'length',output:[{type:'reasoning',content:'private reasoning'}],stats:{reasoning_output_tokens:7}}})}\n\n`,{status:200});
 t.after(()=>{globalThis.fetch=originalFetch;log.mock.restore();if(oldDebug===undefined)delete process.env.JARVIS_DEBUG;else process.env.JARVIS_DEBUG=oldDebug;});
 const api=async url=>new URL(url).pathname==='/api/v1/models'?response({models:[{key:'vision-test',type:'llm',capabilities:{vision:true,reasoning:{allowed_options:['on','off']}},loaded_instances:[{id:'owner-instance'}]}]}):response({},404);
 const runtime=createVisionRuntime({config:{...base,chatUrl:'http://127.0.0.1:1234/v1/chat/completions'},schedule:(fn,options)=>fn({signal:options.signal}),fetchImpl:api});
 await assert.rejects(runtime.analyze({buffer:media,mimeType:'image/png',question:'Describe this synthetic image.'}),{code:'EMPTY_MODEL_OUTPUT'});
 const row=logs.find(args=>args[0]==='[VISION MODEL DIAGNOSTIC]');
 assert.ok(row,JSON.stringify(logs));const diagnostic=JSON.parse(row[1]);assert.equal(diagnostic.protocol,'lmstudio-native-v1');assert.equal(diagnostic.finishReason,'length');assert.equal(diagnostic.contentChars,0);assert.equal(diagnostic.reasoningChars,'private reasoning'.length);
 assert.equal(JSON.stringify(diagnostic).includes('private reasoning'),false);assert.equal(JSON.stringify(diagnostic).includes('Describe this synthetic image.'),false);
});
