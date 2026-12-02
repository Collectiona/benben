'use strict';

// End-to-end Browser Use task over two isolated synthetic web-app origins.
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const {execFileSync}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const {chromium}=require('playwright-core');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
const {runToolAgent}=require('../core/tool_agent');
const {createConfirmedAction}=require('../core/confirmed_action');
const {createWebAccess}=require('../core/web_access');

const note='clearance confirmed';
const pages=new Map([
  ['https://facilities.example/', '<!doctype html><html lang="en"><title>Facilities desk</title><body><main><h1>Facilities desk</h1><a href="https://checks.example/inspection">Open inspection checklist</a><p>Read only fixture landing page.</p></main></body></html>'],
  ['https://checks.example/inspection', '<!doctype html><html lang="en"><title>Inspection checklist</title><body><main><h1>Inspection checklist</h1><label>Inspector note <input type="text" aria-label="Inspector note"></label><button type="button" aria-label="Save inspection note" onclick="document.querySelector(\'output\').textContent=\'Saved: \'+document.querySelector(\'input\').value">Save</button><output>Not saved</output><form><button type="submit" aria-label="Send report">Send report</button></form></main></body></html>']
]);

(async()=>{
  const root=path.resolve(__dirname,'..'),config=createConfig(root);
  assert.equal(config.model,'qwen3-4b','Live multi-app browser smoke keeps Qwen3-4B.');
  const web=createWebAccess({chromium,lookup:async()=>[{address:'93.184.216.34',family:4}],idleMs:1,request:async url=>({status:200,headers:{'content-type':'text/html; charset=utf-8'},body:Buffer.from(pages.get(new URL(url).href)||'<title>Not found</title><h1>Not found</h1>'),url})});
  const adapter=createLocalModelAdapter(config),modelLatencyMs=[],gpuSamples=[];
  let modelCalls=0;
  const sampleGpu=()=>{try{const row=execFileSync('nvidia-smi',['--query-gpu=memory.used,utilization.gpu','--format=csv,noheader,nounits'],{encoding:'utf8',timeout:1500}).trim().split(',');gpuSamples.push({vramMiB:Number(row[0]),gpuPercent:Number(row[1])});}catch{}};
  sampleGpu();const sampler=setInterval(sampleGpu,1000);sampler.unref();
  const started=performance.now(),freeBefore=os.freemem(),rssBefore=process.memoryUsage().rss;
  const history=[];let sessionId;
  const context=gate=>({voice:false,signal:undefined,maxTokens:768,maxAgentSteps:4,webAccess:web,checkAbort(signal){if(signal?.aborted)throw signal.reason||new Error('Aborted');},chat:async(messages,options)=>{modelCalls++;const t=performance.now();try{return await adapter.chat(messages,{...options,temperature:0.1,signal:options.signal});}finally{modelLatencyMs.push(Math.round(performance.now()-t));}},prepareAction:payload=>gate.prepare(payload)});
  async function confirmedTurn(prompt,expectedOperation,expectedTarget){
    const gate=createConfirmedAction();
    const answer=await runToolAgent(prompt,history,context(gate));
    const id=answer.match(/Confirm action ([a-f0-9]{16})/i)?.[1];
    assert.ok(id,`No confirmed action for ${prompt}: ${answer}`);
    assert.match(answer,/browser_session_action/);
    const from=answer.indexOf('\n{'),to=answer.lastIndexOf('\nConfirm action '+id);
    const payload=JSON.parse(answer.slice(from+1,to));
    assert.equal(payload.operation,expectedOperation);
    assert.equal(payload.target,expectedTarget);
    if(!sessionId)sessionId=payload.sessionId;else assert.equal(payload.sessionId,sessionId,'Agent must continue in the same temporary session.');
    const result=await gate.handle('Confirm action '+id);
    history.push({role:'user',content:prompt},{role:'assistant',content:answer},{role:'user',content:'Confirm action '+id},{role:'assistant',content:result});
    return {answer,result};
  }
  try{
    const linkProbe=await web.followLink('https://facilities.example/','Open inspection checklist');
    assert.equal(linkProbe.title,'Inspection checklist','The synthetic cross-app link must work before model routing is measured.');
    const discoverPrompt='Using Browser Use, open the public facilities page https://facilities.example/, then tell me what is linked to the inspection checklist and give me its URL.';
    modelCalls++;
    const t0=performance.now();
    const discovered=await runToolAgent(discoverPrompt,[],context(createConfirmedAction()));
    modelLatencyMs.push(Math.round(performance.now()-t0));
    assert.match(discovered,/https:\/\/checks\.example\/inspection/i,'The agent did not discover the linked second app URL from the page.');
    history.push({role:'user',content:discoverPrompt},{role:'assistant',content:discovered});
    const next=`Open a new temporary Browser Use session at https://checks.example/inspection. Prepare only one fill action for the field named exactly "Inspector note", using the text "${note}". Do not save it yet; wait for confirmation.`;
    await confirmedTurn(next,'fill','Inspector note');
    assert.match(history.at(-1).content,/filled/i);
    await confirmedTurn('On the same browser page https://checks.example/inspection, prepare a click for the control whose accessible name is exactly "Save inspection note".','click','Save inspection note');
    const observed=await web.sessionSnapshot(sessionId);
    assert.match(observed.url,/checks\.example\/inspection/);
    assert.match(observed.text,/Saved: clearance confirmed/);
    await assert.rejects(web.sessionInteract(sessionId,{operation:'click',target:'Send report'}),/submission/);
    sampleGpu();
    console.log(JSON.stringify({pass:true,model:config.model,browser:'Edge via Playwright Core, request-intercepted local fixture',origins:['facilities.example','checks.example'],steps:['discover linked second app URL','open persistent session','fill semantically named field with confirmation','save with confirmation','fresh snapshot verification'],observed:observed.text.match(/Saved:.*?(?=\n|$)/)?.[0],formSubmissionBlocked:true,metrics:{elapsedMs:Math.round(performance.now()-started),modelCalls,modelLatencyMs,ramTotalMiB:Math.round(os.totalmem()/1048576),ramFreeBeforeMiB:Math.round(freeBefore/1048576),ramFreeAfterMiB:Math.round(os.freemem()/1048576),processRssBeforeMiB:Math.round(rssBefore/1048576),processRssAfterMiB:Math.round(process.memoryUsage().rss/1048576),sampledMaxVramMiB:gpuSamples.length?Math.max(...gpuSamples.map(x=>x.vramMiB)):null,sampledMaxGpuPercent:gpuSamples.length?Math.max(...gpuSamples.map(x=>x.gpuPercent)):null,gpuSampleCount:gpuSamples.length}}));
  }finally{clearInterval(sampler);if(sessionId)await web.closeSession(sessionId);await web.close();}
})().catch(error=>{console.error('LIVE_BROWSER_MULTIAPP_FAIL',error.stack||error);process.exitCode=1;});
