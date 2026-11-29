'use strict';
// Read-only diagnostic snapshot; production memory and conversation history are never modified.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
const {runToolAgent,makePrompt}=require('../core/tool_agent');
const {createRegistry}=require('../core/tool_registry');
const realRoot=createConfig(path.resolve(__dirname,'..')).projectDir;
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ben-diagnostic-'));
const names=['profile.md','preferences.md','projects.md','goals.md','conversation_log.md'];
const wanted=new Set(process.argv.slice(2).map(x=>x.toUpperCase()));
const valid=['A1','A2','A3','B','C','D','E'];
const originalLog=console.log;
const rows=[];
function report(id,status,component,detail){
 const safe=String(detail).replace(/[\r\n|]+/g,' ').slice(0,1800);
 rows.push({id,status,component,detail:safe});
 originalLog([id,status,component,safe].join(' | '));
}
function skip(reason){const e=new Error(reason);e.skip=true;throw e;}
async function check(id,component,fn){
 if(wanted.size&&!wanted.has(id))return;
 const start=Date.now();
 try{report(id,'PASS',component,(await fn())+'; elapsedMs='+(Date.now()-start));}
 catch(e){report(id,e.skip?'SKIP':'FAIL',component,e.message+'; elapsedMs='+(Date.now()-start));}
}
function requireProjectFacts(entries){if(!entries.length)skip('No project entries available in snapshot; A1 must be investigated first');}
const tech=/qwen|lm studio|whisper|vieneu|node(?:\.js)?|python|mcp|nomic|embedding|onnx/iu;
const reason=/(?:vì|do |bởi|nhằm|để |because|due to|so that|VRAM|6\s*GB)/iu;
const isProject=e=>e.file==='projects.md'&&tech.test(e.text);
const isReason=e=>e.file==='projects.md'&&/qwen/iu.test(e.text)&&reason.test(e.text);
const cases=[
 {id:'project',q:'Dự án của chúng ta đang sử dụng công nghệ gì?',memory:true,match:isProject},
 {id:'iphone',q:'Ai dẫn dắt việc phát triển iPhone đầu tiên?',memory:false,match:e=>/iphone/iu.test(e.text)&&/steve jobs/iu.test(e.text)},
 {id:'reason',q:'Tại sao chúng ta lại chọn Qwen3-4B cho dự án?',memory:true,match:isReason}
];
function evidenceDetail(hits){return 'hits='+hits.length+' sources='+hits.map(h=>h.file+':'+h.line).join(',');}
function answerPreview(a){return JSON.stringify(String(a??'').slice(0,450));}
function call(name,args){return {id:'diagnostic-call',type:'function',function:{name,arguments:JSON.stringify(args)}};}
function abort(){return AbortSignal.timeout(60000);}
(async()=>{
 if([...wanted].some(x=>!valid.includes(x)))throw Error('Use stage IDs A1 A2 A3 B C D E');
 fs.mkdirSync(path.join(root,'memory'));
 const counts={};const entries=[];const errors=[];
 process.env.JARVIS_PROJECT_DIR=root;
 process.env.JARVIS_SKIP_MCP='1';
 process.env.JARVIS_DEBUG='1';
 const core=require('../jarvis_v7');
 const adapter=createLocalModelAdapter(createConfig(root));
 for(const file of names){
   try{
     const src=path.join(realRoot,'memory',file);
     const stat=fs.lstatSync(src);
     if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024)throw Error('unsafe or oversized file');
     const contents=fs.readFileSync(src,'utf8');
     fs.writeFileSync(path.join(root,'memory',file),contents);
     const parsed=core.parseEntries(file,contents);
     counts[file]=parsed.length;entries.push(...parsed);
   }catch(e){counts[file]=null;errors.push(file+':'+(e.code||e.message));}
 }
 const project=entries.filter(isProject),reasons=entries.filter(isReason);
 originalLog('[DIAGNOSTIC] snapshot only; configured model='+createConfig(root).model);
 await check('A1','memory_store',async()=>{
   assert.ok(project.length>0,'No recognized technology facts in projects.md; counts='+JSON.stringify(counts)+' errors='+errors.join(','));
   assert.equal(errors.length,0,'Unreadable memory files: '+errors.join(','));
   return 'files='+JSON.stringify(counts)+' projectTechFacts='+project.length+' possibleReasonFacts='+reasons.length;
 });
 for(const stage of ['A2','A3']){
   await check(stage,stage==='A2'?'lexical':'semantic',async()=>{
     requireProjectFacts(project);
     const details=[],failures=[];
     for(const c of cases){
       if(c.id==='reason'&&!reasons.length){details.push('reason=SKIP(no identifiable stored reason)');continue;}
       if(c.id==='iphone'&&entries.some(c.match)){details.push('iphone=SKIP(relevant personal evidence exists)');continue;}
       let embeddingUsed=false;
       const prev=console.log;
       console.log=(...args)=>{
         prev(...args);
         if(args[0]==='[MEMORY QUERY]'){
           try{const row=JSON.parse(args[1]);if(row.mode==='semantic')embeddingUsed=row.embeddingUsed===true;}catch{}
         }
       };
       let hits;
       try{hits=stage==='A2'?await core.diagnosticMemory.peek(c.q):await core.diagnosticMemory.search(c.q);}
       finally{console.log=prev;}
       const ok=(c.memory?hits.some(c.match):hits.length===0)&&(stage!=='A3'||embeddingUsed);
       details.push(c.id+'='+ (ok?'PASS':'FAIL')+'('+evidenceDetail(hits)+(stage==='A3'?' embeddingUsed='+embeddingUsed:'')+')');
       if(!ok)failures.push(c.id);
     }
     assert.equal(failures.length,0,details.join('; '));
     return details.join('; ');
   });
 }
 await check('B','tool_selection',async()=>{
   // Real model, production prompt/schema, no retrieval, no execution.
   const ctx={voice:true,getTime:()=>({}),recallMemory:()=>[],clarifySpeech:()=>{}};
   const registry=createRegistry(ctx);
   const details=[],failures=[];
   for(const c of cases){
     const r=await adapter.chat([{role:'system',content:makePrompt(ctx)},{role:'user',content:c.q}],{tools:registry.tools,temperature:0.45,signal:abort()});
     const calls=r.tool_calls||[];
     const recall=Array.isArray(calls)&&calls.length===1&&registry.resolve(calls[0])?.name==='recall_memory';
     const ok=c.memory?recall:Array.isArray(calls)&&calls.length===0;
     details.push(c.id+'='+ (ok?'PASS':'FAIL')+' tools='+JSON.stringify(Array.isArray(calls)?calls.map(x=>x.function?.name):'invalid'));
     if(!ok)failures.push(c.id);
   }
   assert.equal(failures.length,0,details.join('; '));
   return details.join('; ');
 });
 await check('C','model_baseline',async()=>{
   const ask=async q=>(await adapter.chat([{role:'system',content:'Bạn là trợ lý. Trả lời câu hỏi.'},{role:'user',content:q}],{signal:abort()})).content||'';
   const iphone=await ask(cases[1].q);
   // Unseen project with no supplied context: a correct answer must acknowledge uncertainty.
   const unknown=await ask('Dự án riêng có tên BEN của tôi đang sử dụng công nghệ gì?');
   const ok1=/steve\s+jobs/iu.test(iphone);
   const ok2=/không (?:biết|có|đủ|thể xác định|rõ)|chưa (?:biết|có|đủ)|cung cấp (?:thêm|thông tin)|not know|no information/iu.test(unknown);
   const detail='iphone='+ok1+' '+answerPreview(iphone)+'; unknown='+ok2+' '+answerPreview(unknown)+'; heuristic rubric, inspect answers for hallucinations';
   assert.ok(ok1&&ok2,detail);
   return detail;
 });
 await check('D','context_injection_mock',async()=>{
   const fixture={file:'projects.md',line:1,text:'DIAGNOSTIC-ATLAS uses SQLITE-482'};
   const captured=[];let recall=0;
   const ctx={voice:true,checkAbort:s=>s?.throwIfAborted(),peekMemory:async()=>[fixture],
     recallMemory:async()=>{recall++;return [fixture];},
     chat:async(messages,opts)=>{
       captured.push({messages,opts});
       return captured.length===1?{tool_calls:[call('recall_memory',{query:'Atlas'})]}:{content:'SQLITE-482'};
     }};
   const history=[{role:'user',content:'Prior topic'},{role:'assistant',content:'Prior answer'}];
   const answer=await runToolAgent('What database does Atlas use?',history,ctx);
   assert.equal(answer,'SQLITE-482');assert.equal(recall,1);assert.equal(captured.length,2);
   assert.ok(captured[0].messages[0].content.includes(fixture.text));
   assert.deepEqual(captured[0].messages.slice(1,-1),history);
   assert.equal(captured[1].messages.at(-1).role,'tool');
   assert.ok(captured[1].messages.at(-1).content.includes(fixture.text));
   assert.equal(captured[1].opts.tools,undefined);
   return 'actual Agent Core; fake model callback only; initial + recall injection and history verified';
 });
 await check('E','agent_core_live',async()=>{
   requireProjectFacts(project);
   // Actual runtime core, isolated copy of user memory, no MCP transport/history writes.
   const details=[],failures=[];
   for(const c of cases){
     if(c.id==='reason'&&!reasons.length){details.push('reason=SKIP(no identifiable stored reason)');continue;}
     let evidenceInjected=false,recallCalled=false;
     const prev=console.log;
     console.log=(...args)=>{
       prev(...args);
       try{
         if(args[0]==='[MEMORY INJECT]'){const d=JSON.parse(args[1]);if(d.entries>0)evidenceInjected=true;}
         if(args[0]==='[TOOL CALL]'){const d=JSON.parse(args[1]);if(d.tools.some(t=>t.name==='recall_memory'))recallCalled=true;}
       }catch{}
     };
     let answer;
     try{answer=await core.runAgent(c.q,[],true,null,abort());}finally{console.log=prev;}
     const knownTerms=project.flatMap(e=>e.text.match(new RegExp(tech.source,'giu'))||[]);
     const mentionsStoredTech=knownTerms.some(t=>String(answer).toLowerCase().includes(t.toLowerCase()));
     const ok=c.id==='project'?evidenceInjected&&mentionsStoredTech:
       c.id==='iphone'? !recallCalled&&/steve\s+jobs/iu.test(answer):
       evidenceInjected&&reason.test(answer);
     details.push(c.id+'='+ (ok?'PASS':'FAIL')+' injected='+evidenceInjected+' recall='+recallCalled+' answer='+answerPreview(answer));
     if(!ok)failures.push(c.id);
   }
   assert.equal(failures.length,0,details.join('; '));
   return details.join('; ')+'; heuristic rubric, verify against sources';
 });
 originalLog('SUMMARY | '+rows.filter(r=>r.status==='PASS').length+' PASS | '+rows.filter(r=>r.status==='FAIL').length+' FAIL | '+rows.filter(r=>r.status==='SKIP').length+' SKIP');
 process.exitCode=rows.some(r=>r.status==='FAIL')?1:rows.some(r=>r.status==='SKIP')?2:0;
})().catch(e=>{report('RUN','FAIL','runner',e.message);process.exitCode=1;}).finally(()=>fs.rmSync(root,{recursive:true,force:true}));
