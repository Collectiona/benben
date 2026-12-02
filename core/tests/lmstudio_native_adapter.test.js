'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createLmStudioNativeAdapter,inputFrom,endpointFrom}=require('../../adapters/lmstudio_native');
const {createConfig}=require('../../config/runtime');

const config={...createConfig(__dirname,{}),chatUrl:'http://127.0.0.1:1234/v1/chat/completions',model:'instance-1',maxTokens:768,visionContextTokens:4096};
function stream(events){return new ReadableStream({start(controller){for(const event of events)controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));controller.close();}});}

test('native adapter maps local image inputs and exposes only visible message deltas',async()=>{
 let request;const chunks=[],diagnostics=[];
 const adapter=createLmStudioNativeAdapter(config,{allowedReasoningOptions:['on','off'],fetchImpl:async(url,options)=>{request={url,body:JSON.parse(options.body)};return {ok:true,body:stream([
  {type:'reasoning.delta',content:'private chain'},
  {type:'message.delta',content:'A teal '},
  {type:'message.delta',content:'triangle.'},
  {type:'chat.end',result:{finish_reason:'stop',stats:{input_tokens:10,total_output_tokens:5,reasoning_output_tokens:0}}}
 ])};}});
 const answer=await adapter.chatStream([{role:'system',content:'Private system instruction.'},{role:'user',content:[{type:'text',text:'Describe.'},{type:'image_url',image_url:{url:'data:image/png;base64,AAAA'}}]}],{onChunk:x=>chunks.push(x),onDiagnostic:x=>diagnostics.push(x)});
 assert.equal(request.url,'http://127.0.0.1:1234/api/v1/chat');
 assert.equal(request.body.reasoning,'off');assert.equal(request.body.store,false);assert.equal(request.body.integrations,undefined);
 assert.equal(request.body.system_prompt,'Private system instruction.');assert.deepEqual(request.body.input,[{type:'text',content:'Describe.'},{type:'image',data_url:'data:image/png;base64,AAAA'}]);
 assert.equal(answer,'A teal triangle.');assert.deepEqual(chunks,['A teal ','triangle.']);assert.equal(diagnostics[0].reasoningChars,13);assert.equal(diagnostics[0].toolEvents,0);
});

test('native adapter suppresses and rejects tool-call output instead of exposing arguments',async()=>{
 let exposed='';const adapter=createLmStudioNativeAdapter(config,{allowedReasoningOptions:['off'],fetchImpl:async()=>({ok:true,body:stream([{type:'tool_call.arguments',content:'secret arg'},{type:'chat.end',result:{}}])})});
 await assert.rejects(adapter.chatStream([{role:'user',content:'hello'}],{onChunk:x=>exposed+=x}),/tool call; the call was suppressed/);assert.equal(exposed,'');
});

test('native adapter rejects empty visible output and requires declared reasoning-off support',async()=>{
 const adapter=createLmStudioNativeAdapter(config,{allowedReasoningOptions:['off'],fetchImpl:async()=>({ok:true,body:stream([{type:'reasoning.delta',content:'private only'},{type:'chat.end',result:{finish_reason:'length'}}])})});
 await assert.rejects(adapter.chatStream([{role:'user',content:'hello'}]),e=>e.code==='EMPTY_MODEL_OUTPUT');
 assert.throws(()=>createLmStudioNativeAdapter(config,{allowedReasoningOptions:['on']}),e=>e.code==='MODEL_CAPABILITY_UNAVAILABLE');
});

test('native vision adapter refuses remote image URLs',()=>{
 assert.throws(()=>inputFrom([{role:'user',content:[{type:'image_url',image_url:{url:'https://example.invalid/image.png'}}]}]),/local image data URLs only/);
 assert.equal(endpointFrom('http://localhost:1234/v1/chat/completions'),'http://localhost:1234/api/v1/chat');
 assert.throws(()=>endpointFrom('https://api.example.invalid/v1/chat/completions'),/restricted to a local loopback endpoint/);
 assert.throws(()=>endpointFrom('http://user:secret@127.0.0.1:1234/v1/chat/completions'),/restricted to a local loopback endpoint/);
});
