'use strict';

const {performance}=require('node:perf_hooks');
const {ModelCapabilityError}=require('./local_model');
class ModelOutputError extends Error{constructor(message,diagnostics={}){super(message);this.name='ModelOutputError';this.code='EMPTY_MODEL_OUTPUT';this.diagnostics=Object.freeze({...diagnostics});}}

function endpointFrom(chatUrl){
 const url=new URL(chatUrl);const host=url.hostname.toLowerCase();
 if(!['127.0.0.1','localhost','[::1]'].includes(host)||url.username||url.password)throw new ModelCapabilityError('LM Studio native adapter is restricted to a local loopback endpoint.');
 url.pathname='/api/v1/chat';url.search='';url.hash='';return url.href;
}
function inputFrom(messages){
 const input=[];const systems=[];
 for(const message of messages||[]){
  const role=message?.role;
  if(role==='system'){if(typeof message.content==='string')systems.push(message.content);continue;}
  if(role!=='user'&&role!=='assistant')continue;
  const parts=Array.isArray(message.content)?message.content:[{type:'text',text:typeof message.content==='string'?message.content:''}];
  for(const part of parts){
   if(typeof part==='string'){if(part)input.push({type:'text',content:part});continue;}
   if(part?.type==='text'&&typeof part.text==='string'){input.push({type:'text',content:part.text});continue;}
   if(['image_url','input_image','image'].includes(part?.type)){
    const value=part.image_url?.url||part.url||part.data_url||part.data;
    if(typeof value!=='string'||!/^data:image\/(?:png|jpeg|webp);base64,/i.test(value))throw new ModelCapabilityError('LM Studio native vision adapter accepts local image data URLs only.');
    input.push({type:'image',data_url:value});
   }
  }
 }
 return {systemPrompt:systems.join('\n\n'),input};
}
function createLmStudioNativeAdapter(config,{fetchImpl=globalThis.fetch,allowedReasoningOptions=[]}={}){
 if(!config||typeof config.chatUrl!=='string'||typeof fetchImpl!=='function')throw new TypeError('Invalid LM Studio native adapter configuration.');
 if(!Array.isArray(allowedReasoningOptions)||!allowedReasoningOptions.includes('off'))throw new ModelCapabilityError('LM Studio has not declared that reasoning can be disabled for this model.');
 const endpoint=endpointFrom(config.chatUrl);
 const maxTokens=requested=>Math.min(Math.max(1,Number(requested)||config.maxTokens||512),config.maxTokens||config.modelCapabilities?.contextWindowTokens||512);
 async function chatStream(messages,{temperature=0.2,maxTokens:requested,onChunk=null,onDiagnostic=null,signal}={}){
  const converted=inputFrom(messages);if(!converted.input.length)throw new ModelOutputError('No supported user input was provided.');
  const start=performance.now();let firstVisibleMs=null,visible='',reasoningChars=0,toolEvents=0,eventCount=0,usage=null,finishReason=null,protocolError=null,buffer='';
  const response=await fetchImpl(endpoint,{method:'POST',headers:{'content-type':'application/json'},signal,body:JSON.stringify({model:config.model,input:converted.input,system_prompt:converted.systemPrompt,temperature,max_output_tokens:maxTokens(requested),context_length:config.visionContextTokens||config.modelCapabilities?.contextWindowTokens||4096,reasoning:'off',store:false,stream:true})});
  if(!response.ok)throw new Error(`LM Studio native chat returned ${response.status}.`);
  if(!response.body)throw new Error('LM Studio native chat returned no stream.');
  const decoder=new TextDecoder();
  const takeLine=line=>{
   if(!line.startsWith('data:'))return;const raw=line.slice(5).trim();if(!raw||raw==='[DONE]')return;
   let event;try{event=JSON.parse(raw);}catch{return;}eventCount++;
   if(event.type==='message.delta'){
    const text=typeof event.content==='string'?event.content:'';
    if(text){if(firstVisibleMs===null)firstVisibleMs=Math.round(performance.now()-start);visible+=text;onChunk?.(text);}
   }else if(event.type==='reasoning.delta')reasoningChars+=typeof event.content==='string'?event.content.length:0;
   else if(typeof event.type==='string'&&event.type.startsWith('tool_call'))toolEvents++;
   else if(event.type==='error')protocolError=event.error?.message||'LM Studio native stream failed.';
   else if(event.type==='chat.end'){
    const result=event.result||{};finishReason=result.finish_reason||result.stop_reason||null;
    const stats=result.stats||{};usage={inputTokens:Number(stats.input_tokens)||0,completionTokens:Number(stats.total_output_tokens)||0,reasoningTokens:Number(stats.reasoning_output_tokens)||0,tokensPerSecond:Number(stats.tokens_per_second)||0,timeToFirstTokenSeconds:Number(stats.time_to_first_token_seconds)||0};
    // LM Studio documents chat.end.result.output as the authoritative
    // aggregate response. Recover visible text if a compatible runtime omits
    // message.delta events, while never exposing reasoning or tool payloads.
    if(Array.isArray(result.output)){
     const messages=[];
     for(const item of result.output){
      if(item?.type==='message'){
       if(typeof item.content==='string')messages.push(item.content);
       else if(Array.isArray(item.content))messages.push(item.content.map(part=>part?.type==='text'&&typeof part.text==='string'?part.text:'').join(''));
      }else if(item?.type==='reasoning')reasoningChars+=typeof item.content==='string'?item.content.length:0;
      else if(item?.type==='tool_call')toolEvents++;
     }
     if(!visible.trim()){
      visible=messages.join('');
      if(visible.trim()){
       firstVisibleMs=Math.round(performance.now()-start);
       onChunk?.(visible);
      }
     }
    }
   }
  };
  for await(const bytes of response.body){buffer+=decoder.decode(bytes,{stream:true});let nl;while((nl=buffer.indexOf('\n'))>=0){takeLine(buffer.slice(0,nl).trimEnd());buffer=buffer.slice(nl+1);}}
  buffer+=decoder.decode();if(buffer.trim())takeLine(buffer.trim());
  if(protocolError)throw new Error(protocolError);
  if(toolEvents)throw new ModelCapabilityError('Vision response attempted a tool call; the call was suppressed.');
  const answer=visible.trim();
  onDiagnostic?.({modelId:config.model,requestedTokens:maxTokens(requested),finishReason,usage,reasoningChars,toolEvents,eventCount,contentChars:answer.length,firstVisibleMs,protocol:'lmstudio-native-v1'});
  if(!answer)throw new ModelOutputError('LM Studio native stream returned no visible answer.',{modelId:config.model,finishReason,reasoningChars,eventCount});
  return answer;
 }
 async function chat(messages,options={}){let content='';const final=await chatStream(messages,{...options,onChunk:chunk=>{content+=chunk;}});return {role:'assistant',content:final,tool_calls:[],finishReason:null,usage:null,modelId:config.model};}
 return Object.freeze({chat,chatStream,protocol:'lmstudio-native-v1'});
}

module.exports={createLmStudioNativeAdapter,inputFrom,endpointFrom};
