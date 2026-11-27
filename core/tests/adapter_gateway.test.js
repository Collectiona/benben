'use strict';
const {test,mock}=require('node:test');
const assert=require('node:assert/strict');
const {createLocalModelAdapter}=require('../../adapters/local_model');
const {discoverMcpTools}=require('../mcp_gateway');
const config={model:'alternate',chatUrl:'http://127.0.0.1:1234/v1/chat/completions',maxTokens:512,embeddingModel:'alternate-embed',embeddingsUrl:'http://127.0.0.1:1234/v1/embeddings',embeddingBatchSize:16};
test('alternative compatible model omits Qwen thinking option',async()=>{
 const fetch=mock.method(globalThis,'fetch',async(url,opts)=>{const b=JSON.parse(opts.body);assert.equal(b.model,'alternate');assert.equal(b.chat_template_kwargs,undefined);return {ok:true,json:async()=>({choices:[{message:{content:'ok'},finish_reason:'stop'}]})};});
 try{assert.equal((await createLocalModelAdapter(config,{JARVIS_LLM_THINKING_OPTION:'none'}).chat([])).content,'ok');}finally{fetch.mock.restore();}
});
test('embedding adapter sends configured model and prefix',async()=>{
 const fetch=mock.method(globalThis,'fetch',async(url,opts)=>{const b=JSON.parse(opts.body);assert.equal(b.model,'alternate-embed');assert.deepEqual(b.input,['query: test']);return {ok:true,json:async()=>({data:[{index:0,embedding:[1,2]}]})};});
 try{assert.deepEqual(await createLocalModelAdapter(config,{}).embedTexts(['test'],'query: '),[[1,2]]);}finally{fetch.mock.restore();}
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
