'use strict';

// Local-only synthetic video holdout: two visual scenes plus offline SAPI speech and Whisper STT.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const {createConfig}=require('../config/runtime');
const {createLmStudioNativeAdapter}=require('../adapters/lmstudio_native');
const {createMultimodalAdapter}=require('../core/multimodal_adapter');

const base=createConfig(path.resolve(__dirname,'..'));
const modelId='liquid/lfm3-vl-2b';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ben-video-holdout-'));
const offlineEnv={...process.env,JARVIS_VOICE_OFFLINE:'1',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'};
function gpuSample(){try{const row=execFileSync('nvidia-smi',['--query-gpu=memory.used,utilization.gpu','--format=csv,noheader,nounits'],{encoding:'utf8',timeout:1500}).trim().split(',');return {vramMiB:Number(row[0]),gpuPercent:Number(row[1])};}catch{return null;}}
function run(exe,args,options={}){return execFileSync(exe,args,{encoding:'utf8',timeout:options.timeout||120000,maxBuffer:8*1024*1024,windowsHide:true,...options});}

(async()=>{
  let instanceId=null,loadedByUs=false;
  try{
    const vramBeforeLoad=gpuSample(),ramBeforeLoadMiB=Math.round(os.freemem()/1048576),loadStarted=performance.now();
    const beforeModels=(await(await fetch('http://127.0.0.1:1234/api/v1/models',{signal:AbortSignal.timeout(5000)})).json()).models;
    const selected=beforeModels.find(item=>item.key===modelId);assert.ok(selected,'Local LFM3-VL-2B is not installed.');
    const reasoningOptions=selected.capabilities?.reasoning?.allowed_options||[];
    assert.ok(reasoningOptions.includes('off'),'LM Studio did not declare native reasoning-off support.');
    if(!selected.loaded_instances?.length){
      const response=await fetch('http://127.0.0.1:1234/api/v1/models/load',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:modelId,context_length:4096,flash_attention:true,offload_kv_cache_to_gpu:false}),signal:AbortSignal.timeout(90000)});
      const loaded=await response.json();if(!response.ok)throw Error('Local VLM load failed: '+JSON.stringify(loaded));
      instanceId=loaded.instance_id;loadedByUs=true;
    }
    const loadMs=loadedByUs?Math.round(performance.now()-loadStarted):0;
    const speechPath=path.join(root,'synthetic-speech.wav');
    const videoPath=path.join(root,'synthetic-events.mp4');
    const speechCode="import pyttsx3,sys; e=pyttsx3.init('sapi5'); e.setProperty('rate',150); e.save_to_file('The red marker turns green at the scene change.',sys.argv[1]); e.runAndWait(); e.stop()";
    const speechStarted=performance.now();
    run(path.resolve(__dirname,'..','.venv','Scripts','python.exe'),['-c',speechCode,speechPath],{timeout:30000});
    assert.ok(fs.existsSync(speechPath)&&fs.statSync(speechPath).size>44,'Offline SAPI did not produce test speech.');
    const speechMs=Math.round(performance.now()-speechStarted);
    const encodeStarted=performance.now();
    const filter='[0:v]drawbox=x=80:y=60:w=160:h=120:color=red:t=fill[a];[1:v]drawbox=x=80:y=60:w=160:h=120:color=green:t=fill[b];[a][b]concat=n=2:v=1:a=0,format=yuv420p[v];[2:a]adelay=1000,apad=whole_dur=8[aud]';
    run('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-y','-f','lavfi','-i','color=c=blue:s=320x240:r=5:d=4','-f','lavfi','-i','color=c=yellow:s=320x240:r=5:d=4','-i',speechPath,'-filter_complex',filter,'-map','[v]','-map','[aud]','-t','8','-c:v','libx264','-preset','ultrafast','-crf','35','-c:a','aac',videoPath],{timeout:30000});
    const encodeMs=Math.round(performance.now()-encodeStarted);
    const capabilities={...base.modelCapabilities,protocol:'lmstudio-native-v1',toolCalling:false,streaming:true,vision:true,contextWindowTokens:4096};
    const config={...base,model:modelId,maxTokens:768,visionContextTokens:4096,modelCapabilities:capabilities};
    const model=createLmStudioNativeAdapter(config,{allowedReasoningOptions:reasoningOptions});let firstVisibleMs=null,diagnostic=null;
    let modelStreamStarted=null;
    const stream=async(messages,options={})=>{modelStreamStarted=performance.now();return model.chatStream(messages,{...options,onChunk:text=>{if(firstVisibleMs===null)firstVisibleMs=performance.now()-modelStreamStarted;options.onChunk?.(text);},onDiagnostic:value=>{diagnostic=value;}});};
    let inferStart=performance.now(),transcriptResult=null,sttMs=null;
    const transcribeAudio=async({path:audioPath,signal})=>{
      const sttStarted=performance.now();
      const output=run(path.resolve(__dirname,'..','.venv','Scripts','python.exe'),[path.join(__dirname,'..','voice','transcribe_media.py'),audioPath],{timeout:90000,signal,env:{...offlineEnv,JARVIS_STT_DEVICE:'cpu',JARVIS_STT_COMPUTE_TYPE:'int8',JARVIS_STT_MODEL:'large-v3-turbo'}});
      sttMs=Math.round(performance.now()-sttStarted);transcriptResult=JSON.parse(output.trim());
      return transcriptResult;
    };
    const multimodal=createMultimodalAdapter({chat:model.chat,chatStream:stream,capabilities,transcribeAudio,maxFrames:12,maxDimension:640,timeoutMs:60000});
    const gpuBeforeInference=gpuSample(),freeBefore=os.freemem();inferStart=performance.now();
    const result=await multimodal.analyzeVideo({buffer:fs.readFileSync(videoPath),mimeType:'video/mp4',question:'Briefly report the two scenes in order with timestamps, quote the spoken sentence, and state the approximate change time. Use at most three concise bullets.',onChunk:()=>{}});
    const elapsedMs=Math.round(performance.now()-inferStart),freeAfter=os.freemem(),gpuAfter=gpuSample();
    const transcript=(transcriptResult?.segments||[]).map(segment=>segment.text).join(' ');
    assert.equal(result.modality,'video');assert.equal(result.coverage,'sparse-samples');
    assert.ok(result.durationSeconds>=7.9&&result.durationSeconds<=8.2,'Unexpected synthetic video duration.');
    assert.ok(result.frames.length>=3&&result.frames.length<=12,'Expected a bounded sample set with the adapter minimum.');
    assert.equal(result.frames[0].seconds,0,'Sampling must begin at the start of the clip.');
    assert.ok(result.frames.at(-1).seconds>=result.durationSeconds-0.5,'Sampling must include the final portion of the clip.');
    assert.equal(result.audio.present,true);assert.equal(result.audio.transcribed,true,'Offline Whisper did not transcribe the audio track.');
    assert.match(transcript,/red/i,'Local STT did not recognize the synthetic speech.');
    assert.match(transcript,/green/i,'Local STT did not recognize the scene-change cue.');
    assert.match(result.text,/red|green/i,'VLM answer did not identify the scene markers.');
    assert.match(result.text,/blue|yellow/i,'VLM answer did not identify the scene backgrounds.');
    assert.doesNotMatch(result.text,/<think>|tool_calls|"arguments"/i);
    const normalize=value=>String(value||'').toLocaleLowerCase('en-US').replace(/[^a-z0-9]+/g,' ').trim();
    const transcriptQuoted=normalize(result.text).includes(normalize(transcript));
    const transitionLine=result.text.split(/\r?\n/).find(line=>/transition|scene change|change time|changes? (?:to|from)/i.test(line))||'';
    const transitionTimes=[...transitionLine.matchAll(/(\d+(?:\.\d+)?)\s*(?:s|sec(?:ond)?s?)\b/gi)].map(match=>Number(match[1]));
    const nearestTransitionError=transitionTimes.length?Math.min(...transitionTimes.map(time=>Math.abs(time-4))):null;
    const transitionTimestamp=nearestTransitionError!==null&&nearestTransitionError<=0.5;
    const silentLine=result.text.split(/\r?\n/).find(line=>/\b(?:no speech|no spoken|silent|silence)\b/i.test(line))||'';
    const silentRange=silentLine.match(/(\d+(?:\.\d+)?)\s*[\u2012-\u2015-]\s*(?:\u2248|~)?(\d+(?:\.\d+)?)\s*(?:s|sec(?:ond)?s?)\b/i);
    const segmentOverlapsClaimedSilence=(transcriptResult?.segments||[]).some(segment=>{
      const start=Number(segment.start),end=Number(segment.end);
      return Number.isFinite(start)&&Number.isFinite(end)&&(!silentRange||(start<Number(silentRange[2])&&end>Number(silentRange[1])));
    });
    const transcriptConsistent=!silentLine||!segmentOverlapsClaimedSilence;
    const answerComplete=diagnostic?.finishReason!=='length';
    const reasoningSuppressed=diagnostic?.reasoningChars===0&&diagnostic?.toolEvents===0;
    const quality={answerComplete,transcriptQuoted,transitionTimestamp,transcriptConsistent,reasoningSuppressed};
    const pass=Object.values(quality).every(Boolean);
    console.log(JSON.stringify({pass,quality,model:modelId,voice:'Windows SAPI offline fixture speech',stt:'faster-whisper large-v3-turbo local-only CPU int8',transcript:transcriptResult?.segments,durationSeconds:result.durationSeconds,frames:result.frames,audio:result.audio,answer:result.text,stream:{firstVisibleMs:firstVisibleMs===null?null:Math.round(firstVisibleMs),diagnostic},metrics:{loadMs,speechMs,encodeMs,sttMs,analysisMs:elapsedMs,ramTotalMiB:Math.round(os.totalmem()/1048576),ramFreeBeforeLoadMiB:ramBeforeLoadMiB,ramFreeBeforeInferenceMiB:Math.round(freeBefore/1048576),ramFreeAfterMiB:Math.round(freeAfter/1048576),vramBeforeLoad:vramBeforeLoad, vramBeforeInference:gpuBeforeInference,gpuAfter}}));
    if(!pass)throw Error('Video quality acceptance failed: check completeness, transcript fidelity, transition timing, transcript consistency, and reasoning suppression.');
  }finally{
    if(loadedByUs&&instanceId){const response=await fetch('http://127.0.0.1:1234/api/v1/models/unload',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({instance_id:instanceId}),signal:AbortSignal.timeout(15000)});if(!response.ok)console.error('VLM_UNLOAD_FAILED',response.status);}
    fs.rmSync(root,{recursive:true,force:true});
  }
})().catch(error=>{console.error('LIVE_VIDEO_MULTIMODAL_FAIL',error.stack||error);process.exitCode=1;});
