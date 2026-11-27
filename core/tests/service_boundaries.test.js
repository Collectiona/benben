'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createConversation}=require('../conversation');
const {createConfig}=require('../../config/runtime');
const {createMemoryService}=require('../memory_service');
test('configuration preserves defaults and accepts alternate local model',()=>{
 const c=createConfig('root',{}); assert.equal(c.model,'qwen3-4b'); assert.equal(c.projectDir,'root');
 assert.equal(createConfig('root',{JARVIS_LLM_MODEL:'alternate'}).model,'alternate');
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
 assert.match(answer,/Test fact/);assert.equal(calls.length,5);
 assert.doesNotMatch(service.insufficientMemoryAnswer('Tại sao?'),/Memory Retrieval/);
 assert.deepEqual(service.getPending(),[]);
});
