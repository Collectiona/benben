'use strict';

const assert=require('node:assert/strict');
const path=require('node:path');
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
  const makeContext=approval=>({voice:false,signal:undefined,maxTokens:512,maxAgentSteps:4,checkAbort(s){if(s?.aborted)throw s.reason||new Error('Aborted');},chat:(messages,options)=>adapter.chat(messages,{...options,temperature:0.1,signal:options.signal}),webAccess:web,prepareAction:payload=>approval.prepare(payload)});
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
    console.log(JSON.stringify({pass:true,model:config.model,browser:'Edge via Playwright Core',steps:['open','semantic fill','confirmed click','fresh snapshot verification'],unseenValue:'unseen teal marker',formSubmissionBlocked:true}));
  }finally{if(sessionId)await web.closeSession(sessionId);await web.close();}
})().catch(error=>{console.error('LIVE_BROWSER_AGENT_FAIL',error.stack||error);process.exitCode=1;});
