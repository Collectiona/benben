'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createConversation}=require('../conversation');
const {createConfig}=require('../../config/runtime');
const {createMemoryService}=require('../memory_service');
test('configuration preserves local defaults, accepts alternate model and bounds generic agent steps',()=>{
 const c=createConfig('root',{}); assert.equal(c.model,'qwen3-4b'); assert.equal(c.projectDir,'root');assert.equal(c.maxAgentSteps,3);assert.equal(c.maxWebAgentSteps,8);
 assert.deepEqual(c.modelCapabilities,{protocol:'openai-chat-completions',toolCalling:true,streaming:true,vision:false,contextWindowTokens:8192});assert.equal(c.chatTemplateKwargs.enable_thinking,undefined);assert.equal(c.historyTokenBudget,1800);
 assert.equal(createConfig('root',{JARVIS_LLM_MODEL:'alternate'}).model,'alternate');
 const alternate=createConfig('root',{JARVIS_LLM_MODEL:'other-family',JARVIS_LLM_CHAT_TEMPLATE_KWARGS:'{"thinking_mode":"off"}',JARVIS_LLM_CONTEXT_TOKENS:'4096',JARVIS_LLM_MAX_TOKENS:'9000',JARVIS_LLM_TOOL_CALLING:'0',JARVIS_LLM_STREAMING:'0'});
 assert.deepEqual(alternate.chatTemplateKwargs,{thinking_mode:'off'});assert.equal(alternate.maxTokens,3840);assert.equal(alternate.modelCapabilities.toolCalling,false);assert.equal(alternate.modelCapabilities.streaming,false);assert.equal(alternate.modelCapabilities.contextWindowTokens,4096);assert.ok(alternate.historyTokenBudget<=alternate.modelCapabilities.contextWindowTokens-alternate.maxTokens);
 assert.equal(createConfig('root',{JARVIS_LLM_VISION:'1'}).modelCapabilities.vision,true);
 assert.throws(()=>createConfig('root',{JARVIS_LLM_CHAT_TEMPLATE_KWARGS:'[]'}),/JSON object/);
 assert.equal(createConfig('root',{JARVIS_AGENT_MAX_STEPS:'6'}).maxAgentSteps,6);
 assert.equal(createConfig('root',{JARVIS_AGENT_MAX_STEPS:'99'}).maxAgentSteps,8);
 assert.equal(createConfig('root',{JARVIS_AGENT_MAX_STEPS:'invalid'}).maxAgentSteps,3);
 assert.equal(createConfig('root',{JARVIS_AGENT_MAX_STEPS:'6'}).maxWebAgentSteps,8);
 assert.equal(createConfig('root',{JARVIS_WEB_AGENT_MAX_STEPS:'2'}).maxWebAgentSteps,2);
 assert.equal(createConfig('root',{JARVIS_WEB_AGENT_MAX_STEPS:'99'}).maxWebAgentSteps,8);
 assert.equal(c.autoExtract,true);assert.equal(createConfig('root',{JARVIS_AUTO_EXTRACT:'0'}).autoExtract,false);
});
test('conversation persists bounded turns and supports clear',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ben-history-'));
 try {const c=createConversation({projectDir:root,historyTurns:2});const h=[];
 for(let i=0;i<3;i++)c.record(h,'u'+i,'a'+i);
 assert.deepEqual(c.readHistory(),h);assert.equal(h.length,4);assert.equal(h[0].content,'u1');
 c.saveHistory([]);assert.deepEqual(c.readHistory(),[]);
 } finally {fs.rmSync(root,{recursive:true,force:true});}
});
test('memory service reads injected store and never invents priority for missing reason',async()=>{
 const calls=[]; const service=createMemoryService({CONFIG:createConfig('root',{}),fs,path,stripJarvisPrefix:s=>s,
 readMemoryFile:async p=>{calls.push(p);return p.endsWith('projects.md')?'# Project\n- Test fact\n':'';}});
 const answer=await service.answerFromMemory('Liệt kê toàn bộ bộ nhớ');
 assert.match(answer,/Test fact/);assert.equal(calls.length,5);assert.ok(!calls.includes('memory/change_history.jsonl'));
 assert.doesNotMatch(service.insufficientMemoryAnswer('Tại sao?'),/Memory Retrieval/);
 assert.deepEqual(service.getPending(),[]);
});
