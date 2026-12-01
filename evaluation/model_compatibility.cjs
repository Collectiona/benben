'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {performance}=require('node:perf_hooks');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');

const root=path.resolve(__dirname,'..');
const base=createConfig(root);
const models=(process.env.JARVIS_AUDIT_MODELS||'qwen3-4b,qwen3.5-9b').split(',').map(x=>x.trim()).filter(Boolean);
const tool={type:'function',function:{name:'lookup_value',description:'Return the synthetic value for one allowed key.',parameters:{type:'object',properties:{key:{type:'string',enum:['blue42']}},required:['key'],additionalProperties:false}}};

(async()=>{
 const results=[];
 for(const model of models){
  const adapter=createLocalModelAdapter({...base,model});
  const signal=AbortSignal.timeout(90000);
  const toolStart=performance.now();
  const response=await adapter.chat([{role:'user',content:'Call lookup_value with key blue42.'}],{tools:[tool],forceTool:true,temperature:0,maxTokens:128,signal});
  assert.equal(response.finishReason,'tool_calls',`${model} did not return normalized tool_calls`);
  assert.equal(response.tool_calls.length,1,`${model} returned unexpected tool call count`);
  assert.equal(response.tool_calls[0].function.name,'lookup_value');
  assert.equal(typeof response.tool_calls[0].function.arguments,'string');
  assert.deepEqual(JSON.parse(response.tool_calls[0].function.arguments),{key:'blue42'});
  const toolMs=Math.round(performance.now()-toolStart);

  const streamStart=performance.now();let firstChunkMs=null,chunkText='';let diagnostics=null;
  const answer=await adapter.chatStream([{role:'user',content:'In one short sentence, explain why leaves are usually green.'}],{maxTokens:128,signal,onChunk:text=>{if(firstChunkMs===null)firstChunkMs=Math.round(performance.now()-streamStart);chunkText+=text;},onDiagnostic:value=>{diagnostics=value;}});
  assert.ok(answer.trim(),`${model} returned no visible streamed answer`);
  assert.equal(chunkText,answer,`${model} stream differs from final text`);
  assert.ok(firstChunkMs!==null,`${model} emitted no visible stream chunk`);
  results.push({model,toolCall:true,toolCallMs:toolMs,streaming:true,firstVisibleMs:firstChunkMs,streamTotalMs:Math.round(performance.now()-streamStart),visibleChars:answer.length,finishReason:diagnostics?.finishReason,reasoningChars:diagnostics?.reasoningChars||0,templateProfile:base.chatTemplateKwargs.enable_thinking===false?'thinking-disabled':'provider-default'});
 }
 console.log(JSON.stringify({pass:true,protocol:base.modelCapabilities.protocol,contextWindowTokens:base.modelCapabilities.contextWindowTokens,results}));
})().catch(error=>{console.error('MODEL_COMPATIBILITY_FAIL',error.message);process.exitCode=1;});
