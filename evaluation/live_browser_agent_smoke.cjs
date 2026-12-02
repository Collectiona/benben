'use strict';

const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const {execFileSync}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
const {runToolAgent}=require('../core/tool_agent');
const {createConfirmedAction}=require('../core/confirmed_action');
const {createWebAccess}=require('../core/web_access');
const {chromium}=require('playwright-core');

const page='<!doctype html><html lang="en"><head><title>Action fixture</title></head><body><main><label>Filter terms <input aria-label="Filter terms" id="filter" type="text"></label><button type="button" aria-label="Apply filter" onclick="document.querySelector(&quot;output&quot;).textContent=&quot;Applied: &quot;+document.querySelector(&quot;input&quot;).value">Apply</button><output>Not applied</output><form><button type="submit" aria-label="Send form">Send</button></form></main></body></html>';

(async()=>{
  const root=path.resolve(__dirname,'..'),config=createConfig(root);
  assert.equal(config.model,'qwen3-4b','Live browser smoke must keep Qwen3-4B baseline.');
  const web=createWebAccess({chromium,lookup:async()=>[{address:'93.184.216.34',family:4}],idleMs:1,request:async url=>({status:200,headers:{'content-type':'text/html; charset=utf-8'},body:Buffer.from(page),url})});
  const adapter=createLocalModelAdapter(config);
  let modelCalls=0;
  const modelLatencyMs=[];
  const gpuSamples=[];
  const sampleGpu=()=>{try{const row=execFileSync('nvidia-smi',['--query-gpu=memory.used,utilization.gpu','--format=csv,noheader,nounits'],{encoding:'utf8',timeout:1500}).trim().split(',');gpuSamples.push({vramMiB:Number(row[0]),gpuPercent:Number(row[1])});}catch{}};
  sampleGpu();
  const sampleTimer=setInterval(sampleGpu,1000);
  sampleTimer.unref();
  const started=performance.now();
  const freeRamBefore=os.freemem();
  const processRssBefore=process.memoryUsage().rss;
  const makeContext=approval=>({voice:false,signal:undefined,maxTokens:512,maxAgentSteps:4,checkAbort(s){if(s?.aborted)throw s.reason||new Error('Aborted');},chat:async(messages,options)=>{modelCalls++;const tick=performance.now();try{return await adapter.chat(messages,{...options,temperature:0.1,signal:options.signal});}finally{modelLatencyMs.push(Math.round(performance.now()-tick));}},webAccess:web,prepareAction:payload=>approval.prepare(payload)});
  const firstGate=createConfirmedAction(),secondGate=createConfirmedAction();
  let sessionId;
  try{
    const request='In the public test page https://fixture.example/interaction, fill the Filter terms field with "unseen teal marker", then click Apply. Do not submit forms. Pause for exact confirmation before each browser action.';
    const first=await runToolAgent(request,[],makeContext(firstGate));
    const firstId=first.match(/Confirm action ([a-f0-9]{16})/i)?.[1];
    assert.ok(firstId,`Qwen did not propose the first browser action: ${first}`);
    assert.match(first,/browser_session_action/);
    const firstPayload=JSON.parse(first.slice(first.indexOf('\n{')+1,first.lastIndexOf('\nConfirm action '+firstId)));
    assert.equal(firstPayload.operation,'fill');
    assert.equal(firstPayload.target,'Filter terms');
    sessionId=firstPayload.sessionId;
    const firstResult=await firstGate.handle('Confirm action '+firstId);
    assert.match(firstResult,/filled/);

    const history=[{role:'user',content:request},{role:'assistant',content:first},{role:'user',content:'Confirm action '+firstId},{role:'assistant',content:firstResult}];
    const second=await runToolAgent('Now click the Apply button in that same browser session.',history,makeContext(secondGate));
    const secondId=second.match(/Confirm action ([a-f0-9]{16})/i)?.[1];
    assert.ok(secondId,`Qwen did not propose the second browser action: ${second}`);
    const secondPayload=JSON.parse(second.slice(second.indexOf('\n{')+1,second.lastIndexOf('\nConfirm action '+secondId)));
    assert.equal(secondPayload.operation,'click');
    const clickResult=await secondGate.handle('Confirm action '+secondId);
    assert.match(clickResult,/Applied: unseen teal marker/);
    const observed=await web.sessionSnapshot(sessionId);
    assert.match(observed.text,/Applied: unseen teal marker/);
    await assert.rejects(web.sessionInteract(sessionId,{operation:'click',target:'Send form'}),/submission/);
    sampleGpu();
    console.log(JSON.stringify({pass:true,model:config.model,browser:'Edge via Playwright Core',steps:['open','semantic fill','confirmed click','fresh snapshot verification'],unseenValue:'unseen teal marker',formSubmissionBlocked:true,metrics:{elapsedMs:Math.round(performance.now()-started),modelCalls,modelLatencyMs,ramTotalMiB:Math.round(os.totalmem()/1048576),ramFreeBeforeMiB:Math.round(freeRamBefore/1048576),ramFreeAfterMiB:Math.round(os.freemem()/1048576),processRssBeforeMiB:Math.round(processRssBefore/1048576),processRssAfterMiB:Math.round(process.memoryUsage().rss/1048576),sampledMaxVramMiB:gpuSamples.length?Math.max(...gpuSamples.map(x=>x.vramMiB)):null,sampledMaxGpuPercent:gpuSamples.length?Math.max(...gpuSamples.map(x=>x.gpuPercent)):null,gpuSampleCount:gpuSamples.length}}));
  }finally{clearInterval(sampleTimer);if(sessionId)await web.closeSession(sessionId);await web.close();}
})().catch(error=>{console.error('LIVE_BROWSER_AGENT_FAIL',error.stack||error);process.exitCode=1;});
