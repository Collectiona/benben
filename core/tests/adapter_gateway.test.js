'use strict';
const {test,mock}=require('node:test');
const assert=require('node:assert/strict');
const {createLocalModelAdapter,normalizeResponse}=require('../../adapters/local_model');
const {createLmStudioNativeAdapter}=require('../../adapters/lmstudio_native');
const {discoverMcpTools}=require('../mcp_gateway');
const config={model:'alternate',chatUrl:'http://127.0.0.1:1234/v1/chat/completions',maxTokens:512,embeddingModel:'alternate-embed',embeddingsUrl:'http://127.0.0.1:1234/v1/embeddings',embeddingBatchSize:16};
test('model family name does not implicitly select template options',async()=>{
 const fetch=mock.method(globalThis,'fetch',async(url,opts)=>{const b=JSON.parse(opts.body);assert.equal(b.model,'qwen3.5-9b');assert.equal(b.chat_template_kwargs,undefined);return {ok:true,json:async()=>({choices:[{message:{content:'ok'},finish_reason:'stop'}]})};});
 try{assert.equal((await createLocalModelAdapter({...config,model:'qwen3.5-9b'}).chat([])).content,'ok');}finally{fetch.mock.restore();}
});
test('explicit template profile is forwarded without entering the core response contract',async()=>{
 const profile={enable_thinking:false,custom_flag:'off'},requests=[];
 const fetch=mock.method(globalThis,'fetch',async(url,opts)=>{const body=JSON.parse(opts.body);requests.push(body);return body.stream?new Response(`data: ${JSON.stringify({choices:[{delta:{content:'visible'},finish_reason:'stop'}]})}\n\ndata: [DONE]\n\n`,{status:200}):new Response(JSON.stringify({model:'qwen3-4b',choices:[{message:{content:'answer',reasoning_content:'private'},finish_reason:'stop'}]}),{status:200,headers:{'content-type':'application/json'}});});
 try{const adapter=createLocalModelAdapter({...config,model:'qwen3-4b',chatTemplateKwargs:profile});const message=await adapter.chat([]);assert.equal(message.content,'answer');assert.equal(message.hasReasoning,true);assert.equal(message.reasoning_content,undefined);await adapter.chatStream([]);assert.deepEqual(requests.map(x=>x.chat_template_kwargs),[profile,profile]);}finally{fetch.mock.restore();}
});
test('response normalization accepts object arguments, legacy function_call, text blocks and alternate stop_reason',()=>{
 const normalized=normalizeResponse({model:'local-model',stop_reason:'tool_use',choices:[{message:{role:'assistant',content:[{type:'text',text:'part A'},{type:'image',data:'ignored'},{type:'text',text:' part B'}],function_call:{name:'lookup',arguments:{key:'x'}},reasoning:'private'}}]},{model:'fallback'});
 assert.equal(normalized.content,'part A part B');assert.equal(normalized.finishReason,'tool_use');assert.equal(normalized.hasReasoning,true);assert.equal(normalized.reasoning,undefined);assert.equal(normalized.tool_calls.length,1);assert.equal(normalized.tool_calls[0].function.name,'lookup');assert.deepEqual(JSON.parse(normalized.tool_calls[0].function.arguments),{key:'x'});assert.ok(normalized.tool_calls[0].id);
});
test('configured non-streaming profile streams one final visible answer and clamps output to its context',async()=>{
 const requests=[],chunks=[];const profile={...config,maxTokens:512,modelCapabilities:{protocol:'openai-chat-completions',toolCalling:true,streaming:false,contextWindowTokens:4096}};
 const fetch=mock.method(globalThis,'fetch',async(url,opts)=>{requests.push(JSON.parse(opts.body));return new Response(JSON.stringify({choices:[{message:{content:[{type:'text',text:'visible answer'}]},finish_reason:'stop'}]}),{status:200,headers:{'content-type':'application/json'}});});
 try{const text=await createLocalModelAdapter(profile).chatStream([],{maxTokens:9000,onChunk:t=>chunks.push(t)});assert.equal(text,'visible answer');assert.deepEqual(chunks,['visible answer']);assert.equal(requests.length,1);assert.equal(requests[0].stream,undefined);assert.equal(requests[0].max_tokens,512);}finally{fetch.mock.restore();}
});
test('context-sized output is opt-in and still bounded by the model context',async()=>{
 const requests=[];const profile={...config,modelCapabilities:{protocol:'openai-chat-completions',toolCalling:true,streaming:true,contextWindowTokens:4096}};
 const fetch=mock.method(globalThis,'fetch',async(_url,opts)=>{const body=JSON.parse(opts.body);requests.push(body);return body.stream
  ?new Response(`data: ${JSON.stringify({choices:[{delta:{content:'answer'},finish_reason:'stop'}]})}\n\ndata: [DONE]\n\n`,{status:200})
  :new Response(JSON.stringify({choices:[{message:{content:'answer'},finish_reason:'stop'}]}),{status:200,headers:{'content-type':'application/json'}});});
 try{
  const adapter=createLocalModelAdapter(profile);
  await adapter.chat([],{maxTokens:1024});
  await adapter.chat([],{maxTokens:1024,allowContextBudget:true});
  await adapter.chatStream([],{maxTokens:9000,allowContextBudget:true});
  assert.deepEqual(requests.map(body=>body.max_tokens),[512,1024,3840]);
 }finally{fetch.mock.restore();}
});
test('streaming sends the same configured temperature as the non-streaming adapter',async()=>{
 const temperatures=[];const fetch=mock.method(globalThis,'fetch',async(_url,opts)=>{
  const body=JSON.parse(opts.body);temperatures.push(body.temperature);
  return body.stream
   ?new Response(`data: ${JSON.stringify({choices:[{delta:{content:'visible'},finish_reason:'stop'}]})}\n\ndata: [DONE]\n\n`,{status:200})
   :new Response(JSON.stringify({choices:[{message:{content:'visible'},finish_reason:'stop'}]}),{status:200,headers:{'content-type':'application/json'}});
 });
 try{const adapter=createLocalModelAdapter(config);await adapter.chat([],{temperature:0.55});await adapter.chatStream([],{temperature:0.55});assert.deepEqual(temperatures,[0.55,0.55]);}
 finally{fetch.mock.restore();}
});
test('image payloads require an explicit vision capability and pass through unchanged when enabled',async()=>{
 const message={role:'user',content:[{type:'text',text:'Describe this image.'},{type:'image_url',image_url:{url:'data:image/png;base64,aW1hZ2U='}}]};
 const fetch=mock.method(globalThis,'fetch',async(_url,opts)=>{
  const body=JSON.parse(opts.body);assert.deepEqual(body.messages[0].content,message.content);
  return new Response(JSON.stringify({choices:[{message:{content:'A test image.'},finish_reason:'stop'}]}),{status:200,headers:{'content-type':'application/json'}});
 });
 try{
  const unsupported=createLocalModelAdapter({...config,modelCapabilities:{protocol:'openai-chat-completions',toolCalling:true,streaming:true,vision:false,contextWindowTokens:4096}});
  await assert.rejects(unsupported.chat([message]),{code:'MODEL_CAPABILITY_UNAVAILABLE'});
  assert.equal(fetch.mock.callCount(),0);
  const enabled=createLocalModelAdapter({...config,modelCapabilities:{protocol:'openai-chat-completions',toolCalling:true,streaming:true,vision:true,contextWindowTokens:4096}});
  assert.equal((await enabled.chat([message])).content,'A test image.');
 }finally{fetch.mock.restore();}
});
test('disabled tool capability rejects before sending a tool request',async()=>{
 const fetch=mock.method(globalThis,'fetch',async()=>{throw Error('must not send');});
 try{await assert.rejects(createLocalModelAdapter({...config,modelCapabilities:{protocol:'openai-chat-completions',toolCalling:false,streaming:true,contextWindowTokens:8192}}).chat([],{tools:[{type:'function',function:{name:'x',parameters:{type:'object',properties:{},required:[]}}}]}),{code:'MODEL_CAPABILITY_UNAVAILABLE'});}finally{fetch.mock.restore();}
});
test('stream adapter keeps reasoning private and recovers with the configured budget when the small stream budget is exhausted',async()=>{
 const requests=[],chunks=[],diagnostics=[];
 const fetch=mock.method(globalThis,'fetch',async(url,opts)=>{
  const body=JSON.parse(opts.body);requests.push(body);
  if(body.stream)return new Response(`data: ${JSON.stringify({choices:[{delta:{reasoning_content:'private reasoning'},finish_reason:'length'}]})}\n\ndata: [DONE]\n\n`,{status:200});
  return new Response(JSON.stringify({model:'alternate',choices:[{message:{content:'recovered answer'},finish_reason:'stop'}]}),{status:200,headers:{'content-type':'application/json'}});
 });
 try {
 const result=await createLocalModelAdapter(config).chatStream([{role:'user',content:'synthetic prompt'}],{maxTokens:96,onChunk:t=>chunks.push(t),onDiagnostic:d=>diagnostics.push(d)});
  assert.equal(result,'recovered answer');assert.deepEqual(chunks,['recovered answer']);
  assert.equal(requests[1].max_tokens,config.maxTokens);assert.equal(diagnostics[0].reasoningChars,'private reasoning'.length);assert.equal(diagnostics[1].fallback,true);
  assert.ok(!chunks.join('').includes('private reasoning'));
 } finally {fetch.mock.restore();}
});
test('native stream exposes only assistant content deltas and keeps reasoning/tool metadata out of callbacks',async()=>{
 const chunks=[];const fetch=mock.method(globalThis,'fetch',async()=>new Response([
  `data: ${JSON.stringify({choices:[{delta:{reasoning_content:'private'},finish_reason:null}]})}`,
  `data: ${JSON.stringify({choices:[{delta:{content:'visible'},finish_reason:null}]})}`,
  `data: ${JSON.stringify({choices:[{delta:{tool_calls:[{index:0,function:{arguments:'{"path":"x"}'}}]},finish_reason:null}]})}`,
  `data: ${JSON.stringify({choices:[{delta:{},finish_reason:'stop'}]})}`,
  'data: [DONE]',''
 ].join('\n'),{status:200}));
 try {assert.equal(await createLocalModelAdapter(config).chatStream([{role:'user',content:'synthetic prompt'}],{onChunk:t=>chunks.push(t)}),'visible');assert.deepEqual(chunks,['visible']);}
 finally {fetch.mock.restore();}
});
test('unstructured tool-call tags and arguments never reach streaming or non-streaming callers',async()=>{
 const chunks=[];const fetch=mock.method(globalThis,'fetch',async(_url,opts)=>{
  if(JSON.parse(opts.body).stream)return new Response([
   `data: ${JSON.stringify({choices:[{delta:{content:'Answer. <tool_'}}]})}`,
   `data: ${JSON.stringify({choices:[{delta:{content:'call>\\n{\\"name\\":\\"web_fetch\\",\\"arguments\\":{\\"url\\":\\"https://private.invalid\\"}}\\n</tool_call> Safe.'}}]})}`,
   'data: [DONE]',''
  ].join('\\n'),{status:200});
  return new Response(JSON.stringify({model:'qwen3-4b',choices:[{message:{content:'Answer. <tool_call>{"arguments":{"url":"https://private.invalid"}}</tool_call> Safe.'},finish_reason:'stop'}]}),{status:200});
 });
 try{
  assert.equal(await createLocalModelAdapter(config).chatStream([{role:'user',content:'synthetic prompt'}],{onChunk:text=>chunks.push(text)}),'Answer.  Safe.');
  assert.equal(chunks.join(''),'Answer.  Safe.');
  const normal=await createLocalModelAdapter(config).chat([{role:'user',content:'synthetic prompt'}]);
  assert.equal(normal.content,'Answer.  Safe.');
  assert.equal(JSON.stringify({chunks,normal}).includes('private.invalid'),false);
 }finally{fetch.mock.restore();}
});
test('structured tool streaming returns calls privately while exposing only visible assistant text',async()=>{
 const chunks=[];let request;
 const fetch=mock.method(globalThis,'fetch',async(_url,opts)=>{
  request=JSON.parse(opts.body);
  return new Response([
   `data: ${JSON.stringify({choices:[{delta:{reasoning_content:'private plan'},finish_reason:null}]})}`,
   `data: ${JSON.stringify({choices:[{delta:{content:'Checking the result. ',tool_calls:[{index:0,id:'call_1',type:'function',function:{name:'read_text_file',arguments:'{"path":'}}]},finish_reason:null}]})}`,
   `data: ${JSON.stringify({choices:[{delta:{tool_calls:[{index:0,function:{arguments:'"private.txt"}'}}]},finish_reason:'tool_calls'}]})}`,
   'data: [DONE]',''
  ].join('\n'),{status:200});
 });
 try{
  const result=await createLocalModelAdapter(config).chatCompletionStream([{role:'user',content:'Inspect a file'}],{tools:[{type:'function',function:{name:'read_text_file',parameters:{type:'object'}}}],onChunk:text=>chunks.push(text)});
  assert.equal(request.stream,true);assert.equal(request.tools[0].function.name,'read_text_file');
  assert.equal(result.finishReason,'tool_calls');assert.equal(result.tool_calls[0].function.name,'read_text_file');
  assert.equal(result.tool_calls[0].function.arguments,'{"path":"private.txt"}');
  assert.deepEqual(chunks,['Checking the result. ']);assert.doesNotMatch(chunks.join(''),/private\.txt|private plan/);
 }finally{fetch.mock.restore();}
});
test('native LM Studio chat.end aggregate recovers visible answer when delta events are absent',async()=>{
 const chunks=[];const events=[
  {type:'chat.start',model_instance_id:'vision-test'},
  {type:'chat.end',result:{finish_reason:'stop',output:[{type:'reasoning',content:'private reasoning'},{type:'message',content:'Visible aggregate answer.'}],stats:{total_output_tokens:12}}}
 ];
 const fetchImpl=async()=>new Response(events.map(event=>`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),{status:200});
 const adapter=createLmStudioNativeAdapter({...config,model:'vision-test',visionContextTokens:2048,modelCapabilities:{contextWindowTokens:2048}},{fetchImpl,allowedReasoningOptions:['off']});
 assert.equal(await adapter.chatStream([{role:'user',content:'Describe this synthetic image.'}],{onChunk:text=>chunks.push(text)}),'Visible aggregate answer.');
 assert.deepEqual(chunks,['Visible aggregate answer.']);assert.doesNotMatch(chunks.join(''),/private reasoning/);
});
test('native LM Studio aggregate tool calls are rejected without exposing arguments',async()=>{
 const events=[{type:'chat.end',result:{output:[{type:'tool_call',tool:'unsafe',arguments:{secret:'private'}},{type:'message',content:'Suppressed.'}]}}];
 const fetchImpl=async()=>new Response(events.map(event=>`data: ${JSON.stringify(event)}\n\n`).join(''),{status:200});
 const adapter=createLmStudioNativeAdapter({...config,model:'vision-test',visionContextTokens:2048},{fetchImpl,allowedReasoningOptions:['off']});
 await assert.rejects(adapter.chatStream([{role:'user',content:'Describe this synthetic image.'}]),/tool call/);
});
test('embedding adapter sends configured model and prefix',async()=>{
 const fetch=mock.method(globalThis,'fetch',async(url,opts)=>{const b=JSON.parse(opts.body);assert.equal(b.model,'alternate-embed');assert.deepEqual(b.input,['query: test']);return {ok:true,json:async()=>({data:[{index:0,embedding:[1,2]}]})};});
 try{assert.deepEqual(await createLocalModelAdapter(config).embedTexts(['test'],'query: '),[[1,2]]);}finally{fetch.mock.restore();}
});
const read={name:'read_text_file',inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path']}};
test('gateway only exposes discovered, approved, compatible tools',()=>{
 const handler=()=>{};assert.deepEqual(discoverMcpTools([read,{name:'unknown'}],{read_text_file:handler},['read_text_file']),[{name:'read_text_file',readOnly:true,execute:handler}]);
 assert.deepEqual(discoverMcpTools([read],{read_text_file:handler},[]),[]);
 assert.deepEqual(discoverMcpTools([read,read],{read_text_file:handler},['read_text_file']),[]);
 assert.throws(()=>discoverMcpTools([read],{},['unknown']),/permission/);
});
test('gateway rejects changed required arguments and types',()=>{
 const handler=()=>{};const bad={...read,inputSchema:{...read.inputSchema,required:['path','extra']}};
 assert.deepEqual(discoverMcpTools([bad],{read_text_file:handler},['read_text_file']),[]);
 assert.deepEqual(discoverMcpTools([{...read,inputSchema:{...read.inputSchema,properties:{path:{type:'number'}}}}],{read_text_file:handler},['read_text_file']),[]);
});
