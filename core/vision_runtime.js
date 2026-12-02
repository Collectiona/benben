'use strict';

const {createLocalModelAdapter}=require('../adapters/local_model');
const {createLmStudioNativeAdapter}=require('../adapters/lmstudio_native');
const {createMultimodalAdapter}=require('./multimodal_adapter');
const {performance}=require('node:perf_hooks');

function joinUrl(base,pathname){return new URL(pathname,base.endsWith('/')?base:base+'/').href;}

function createVisionRuntime({config,schedule,fetchImpl=globalThis.fetch,modelKey=config?.visionModel||'',contextLength=config?.visionContextTokens||4096,transcribeAudio}={}){
 if(!config||typeof schedule!=='function'||typeof fetchImpl!=='function')throw Error('Invalid vision runtime configuration');
 if(!Number.isSafeInteger(contextLength)||contextLength<512||contextLength>32768)throw RangeError('Invalid vision context length');
 const origin=new URL(config.chatUrl).origin;
 const management=(path)=>joinUrl(origin,path);

 async function models(signal){
  const response=await fetchImpl(management('/api/v1/models'),{signal});
  if(!response.ok)throw Error(`LM Studio model discovery failed (${response.status}).`);
  const data=await response.json();
  if(!Array.isArray(data.models))throw Error('LM Studio returned an incompatible model inventory.');
  return data.models;
 }
 async function acquire(signal){
  const inventory=await models(signal);
  const candidates=inventory.filter(item=>item?.type==='llm'&&item.capabilities?.vision===true);
  const selected=modelKey?candidates.find(item=>item.key===modelKey):candidates.find(item=>Array.isArray(item.loaded_instances)&&item.loaded_instances.length)||candidates[0];
  if(!selected)throw Error(modelKey?`Configured vision model '${modelKey}' is unavailable or does not declare vision support.`:'No local model currently declares vision support.');
  if(Array.isArray(selected.loaded_instances)&&selected.loaded_instances.length){
   const instance=selected.loaded_instances[0];
   if(typeof instance?.id!=='string'||!instance.id)throw Error('LM Studio returned an invalid loaded vision model instance.');
    return {modelId:instance.id,owned:false,reasoningOptions:selected.capabilities?.reasoning?.allowed_options||[]};
  }
  const response=await fetchImpl(management('/api/v1/models/load'),{
   // Do not abort a load after LM Studio may have created an instance; once the
   // response returns we can always unload the exact instance we own.
   method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({model:selected.key,context_length:contextLength,flash_attention:true,offload_kv_cache_to_gpu:false})
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(`LM Studio could not load the vision model (${response.status}).`);
  if(typeof result.instance_id!=='string'||!result.instance_id)throw Error('LM Studio load response omitted its instance identifier.');
   return {modelId:result.instance_id,owned:true,reasoningOptions:selected.capabilities?.reasoning?.allowed_options||[]};
 }
 async function release(instanceId,signal){
  const response=await fetchImpl(management('/api/v1/models/unload'),{
   method:'POST',headers:{'content-type':'application/json'},signal,
   body:JSON.stringify({instance_id:instanceId})
  });
  if(!response.ok)throw Error(`LM Studio could not unload the vision instance (${response.status}).`);
 }
 async function analyze({buffer,mimeType,question,signal,onChunk,onTiming}={}){
  if(!Buffer.isBuffer(buffer))throw TypeError('Media bytes are required.');
  if(signal?.aborted)throw signal.reason||Object.assign(new Error('Cancelled'),{name:'AbortError'});
  return schedule(async({signal:scheduledSignal})=>{
   let acquired=null;
   try{
    const acquireStarted=performance.now();
    acquired=await acquire(scheduledSignal);
    const modelAcquireMs=Math.round(performance.now()-acquireStarted);
    const nativeAvailable=acquired.reasoningOptions.includes('off');
    const visionConfig={...config,model:acquired.modelId,maxTokens:768,visionContextTokens:contextLength,modelCapabilities:Object.freeze({protocol:nativeAvailable?'lmstudio-native-v1':'openai-chat-completions',toolCalling:false,streaming:true,vision:true,contextWindowTokens:contextLength})};
    const model=nativeAvailable
     ? createLmStudioNativeAdapter(visionConfig,{allowedReasoningOptions:acquired.reasoningOptions})
     : createLocalModelAdapter(visionConfig);
    const diagnostic=details=>{
     if(process.env.JARVIS_DEBUG!=='1')return;
     const safe={
      protocol:details?.protocol||visionConfig.modelCapabilities.protocol,
      finishReason:typeof details?.finishReason==='string'?details.finishReason:null,
      requestedTokens:Number.isFinite(details?.requestedTokens)?details.requestedTokens:null,
      reasoningChars:Number.isFinite(details?.reasoningChars)?details.reasoningChars:0,
      eventCount:Number.isFinite(details?.eventCount)?details.eventCount:0,
      contentChars:Number.isFinite(details?.contentChars)?details.contentChars:0,
      toolEvents:Number.isFinite(details?.toolEvents)?details.toolEvents:0,
      fallback:details?.fallback===true,
      streaming:details?.streaming!==false
     };
     console.log('[VISION MODEL DIAGNOSTIC]',JSON.stringify(safe));
    };
    const chatStream=model.chatStream
     ? (messages,options={})=>model.chatStream(messages,{...options,onDiagnostic:diagnostic})
     : undefined;
    const chat=(messages,options={})=>model.chat(messages,{...options,onDiagnostic:diagnostic});
    const adapter=createMultimodalAdapter({
     chat,
     chatStream,
     capabilities:visionConfig.modelCapabilities,
     transcribeAudio,
     maxVideoBytes:32*1024*1024,
     maxVideoSeconds:900,
     maxFrames:12,
     maxDimension:640,
     timeoutMs:90000
    });
    const result=/^image\//i.test(mimeType||'')
     ? await adapter.analyzeImage({buffer,mimeType,question,signal:scheduledSignal,onChunk})
     : await adapter.analyzeVideo({buffer,mimeType,question,signal:scheduledSignal,onChunk});
    try{onTiming?.({modelAcquireMs,...result.timings,modality:result.modality,durationSeconds:result.durationSeconds,frameCount:result.frames?.length,transcriptChars:result.audio?.transcriptChars||0});}catch{}
    return result;
   }finally{
    if(acquired?.owned)await release(acquired.modelId).catch(error=>console.error('[VISION] unload failed:',error.message));
   }
  },{signal,priority:'background'});
 }
 return Object.freeze({analyze});
}

module.exports={createVisionRuntime};
