'use strict';
const {test,mock}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const Module=require('node:module');
const {EventEmitter}=require('node:events');
const cp=require('node:child_process');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ben-unified-'));
process.env.JARVIS_ADAPTIVE_SPEECH='0'; // baseline tests must not inherit experimental runtime settings
process.env.JARVIS_PROJECT_DIR=root;
process.env.JARVIS_LM_CHAT_URL='http://127.0.0.1:1234/v1/chat/completions';
process.env.JARVIS_LLM_MODEL='qwen3-4b';
// Stub the external MCP constructor, model HTTP response and subprocesses.
// Real runAgent/chat and registry code are exercised, not a real model.
const originalLoad=Module._load;
const shim=mock.method(Module,'_load',function(name,...args){
  if(name==='@modelcontextprotocol/sdk/client/index.js') return {Client:class{}};
  if(name==='@modelcontextprotocol/sdk/client/stdio.js') return {StdioClientTransport:class{}};
  return originalLoad.call(this,name,...args);
});
const launches=[];
mock.method(cp,'spawn',(exe,args)=>{
  const ch=new EventEmitter(); ch.stderr=new EventEmitter(); ch.stdin=new EventEmitter(); ch.unref=()=>{};
  const row={exe,args}; launches.push(row);
  ch.stdin.end=text=>{row.text=text;queueMicrotask(()=>ch.emit('close',0));};
  queueMicrotask(()=>{ch.emit('spawn');if(exe==='powershell.exe'&&!args.join(' ').includes('Set-Clipboard'))ch.emit('close',0);});
  return ch;
});
const {runAgent}=require('../../jarvis_v7');
const {createRegistry}=require('../tool_registry');
const {runToolAgent}=require('../tool_agent');
shim.mock.restore();
let response, requests=[];
mock.method(globalThis,'fetch',async(url,opts)=>{
  const body=JSON.parse(opts.body); requests.push({url,body});
  const message=typeof response==='function'?await response(body):response;
  return {ok:true,json:async()=>({choices:[{message,finish_reason:message.tool_calls?.length?'tool_calls':'stop'}]})};
});
const call=(name,args)=>({type:'function',id:'unit-test-call',function:{name,arguments:JSON.stringify(args)}});
const tool=(name,args)=>({role:'assistant',content:'',tool_calls:[call(name,args)]});
const say=content=>({role:'assistant',content,tool_calls:[]});
function reset(r){response=r;requests=[];launches.length=0;}
function files(){const dir=path.join(root,'notes');return fs.existsSync(dir)?fs.readdirSync(dir).map(f=>fs.readFileSync(path.join(dir,f),'utf8')):[];}
test('direct date and time questions use the authoritative local clock across chat and voice without inference',async()=>{
  reset(say('a model guess that must never be used for the current date'));
  for(const voice of [false,true]){
    const answer=await runAgent('Hôm nay là ngày bao nhiêu?',[],voice);
    assert.match(answer,/^Thời gian hiện tại: .+\(.+\)\.$/u);
  }
  assert.equal(launches.length,0);
  assert.equal(requests.length,0);
});
test('all retired desktop tools are rejected with no side effects',async()=>{
  const before=files();
  for(const [name,args,input] of [
    ['open_app',{app:'notepad'},'Mở Notepad'],
    ['open_note',{},'Mở ghi chú'],
    ['create_note',{text:'test'},'Tạo ghi chú test'],
    ['copy_text',{text:'test'},'Sao chép test']
  ]){
    reset(tool(name,args));
    assert.match(await runAgent(input,[],true),/chưa thực hiện/i);
    assert.equal(launches.length,0);
    assert.deepEqual(files(),before);
  }
});
test('no call means no fallback or fake success on action request',async()=>{
  reset(say('Ben đã lưu ghi chú thành công.')); const before=files();
  assert.match(await runAgent('Lưu cho tôi một ghi chú: không tồn tại',[],true),/chưa thực hiện/i);
  assert.deepEqual(files(),before); assert.equal(requests.length,1);
});
test('no-call claim on a casual utterance is blocked',async()=>{
  reset(say('Ben ghi nhớ: Hôm nay trời đẹp.')); const before=files();
  assert.match(await runAgent('Hôm nay trời đẹp.',[],true),/chưa thực hiện/i);
  assert.deepEqual(files(),before);assert.equal(requests.length,1);
});
test('ordinary conversation retains actual no-tool answer',async()=>{
  reset(say('Chào cậu chủ!'));assert.equal(await runAgent('Xin chào',[],false),'Chào cậu chủ!');assert.equal(requests.length,1);assert.equal(launches.length,0);
});
test('explicit negation blocks even a wrong model call',async()=>{
  reset(tool('open_app',{app:'paint'}));assert.match(await runAgent('Đừng mở Paint',[],true),/chưa thực hiện/i);assert.equal(launches.length,0);
});
test('information question blocks even a wrong model call',async()=>{
  reset(tool('open_app',{app:'notepad'}));assert.match(await runAgent('Notepad có tác dụng gì?',[],true),/chưa thực hiện/i);assert.equal(launches.length,0);
});
test('unknown app and unregistered tool cannot execute',async()=>{
  reset(tool('open_app',{app:'cmd'}));assert.match(await runAgent('Mở CMD',[],true),/không hợp lệ|chưa được cấp quyền/i);
  reset(tool('shell',{command:'x'}));assert.match(await runAgent('Mở ứng dụng',[],true),/không hợp lệ|chưa được cấp quyền/i);assert.equal(launches.length,0);
});
test('note contents invented by model are rejected',async()=>{
  reset(tool('create_note',{text:'Nội dung không được yêu cầu'}));const before=files();
  assert.match(await runAgent('Lưu cho tôi một ghi chú',[],true),/chưa thực hiện/i);assert.deepEqual(files(),before);
});
test('aborted turn does not call model or tool',async()=>{
  reset(tool('open_app',{app:'notepad'})); const ac=new AbortController();ac.abort();
  await assert.rejects(runAgent('Mở Notepad',[],true,null,ac.signal),{name:'AbortError'});assert.equal(requests.length,0);assert.equal(launches.length,0);
});
test('shared registry provides existing clock and file capability schemas only when available',()=>{
  const reg=createRegistry({getTime:()=>({}),readFile:()=>'',listDirectory:()=>'',writeFile:()=>''});
  assert.deepEqual(reg.tools.map(t=>t.function.name),['get_time','read_text_file','list_directory','write_file']);
  assert.equal(reg.resolve(call('write_file',{path:'a.txt',content:'x',extra:true})),null);
  assert.equal(reg.resolve(call('write_file',{path:'a.txt',content:'x'})).readOnly,false);
  assert.equal(reg.resolve(call('read_text_file',{path:'a.txt'})).readOnly,true);
});
test('web capability is added and routed only for an explicit web action',()=>{
 const {requestedWeb,requestedWebAction,selectRoute}=require('../tool_agent');
 assert.equal(requestedWeb('Tim kiem tren Internet ve tai lieu MDN'),true);
 assert.equal(requestedWeb('Tìm 5 dự án AI Local trên GitHub'),true);
 assert.equal(requestedWeb('Find five local AI projects on GitHub'),true);
 assert.equal(requestedWeb('Mở YouTube'),false);
 assert.equal(requestedWeb('Mở trang YouTube trên website'),true);
 assert.equal(requestedWeb('Open https://example.com/projects'),true);
 assert.equal(requestedWeb('Tìm 4 thư viện mã nguồn mở cho AI chạy local'),true);
 assert.equal(requestedWeb('Tìm một số nguyên tố trên tập số nguyên'),false);
 assert.equal(requestedWeb('Tìm tệp cấu hình trong codebase'),false);
 assert.equal(requestedWeb('Use read_text_file to inspect the missing reference and find the index'),false);
 assert.equal(requestedWeb('Internet la gi?'),false);
 assert.equal(requestedWebAction('Tìm thư viện mã nguồn mở trên GitHub'),false);
 assert.equal(requestedWebAction('Mở trang dự án trên website'),true);
 const ordinary=createRegistry({});assert.equal(ordinary.tools.some(t=>t.function.name==='web_search'),false);
 const ctx={wantsWeb:true};const webRegistry=createRegistry(ctx);const route=selectRoute('Tim kiem tren Internet ve tai lieu MDN',ctx,webRegistry,[]);
 assert.deepEqual(route.tools.map(t=>t.function.name),['web_search','web_fetch','browser_open','browser_follow_link']);
});
test('an unqualified open request routes through installed-app discovery, not browser navigation',async()=>{
 const {requestedComputer,requestedWeb}=require('../tool_agent');
 for(const voice of [false,true]){
  const ctx={voice,checkAbort:s=>s?.throwIfAborted(),listApplications:async()=>[{name:'Brave Browser',appId:'Brave.App'}],chat:async(_messages,opts)=>{const names=opts.tools.map(x=>x.function.name);assert.ok(names.includes('application_find'));assert.equal(names.includes('web_search'),false);return say('Tôi cần xác định ứng dụng đã cài trước.');}};
  assert.equal(requestedComputer('Mở brev'),true);
  assert.equal(requestedWeb('Mở YouTube'),false);
  assert.equal(requestedComputer('Mở Brave Browser'),true);
  assert.equal(await runToolAgent('Mở YouTube',[],ctx),'Tôi chưa thực hiện thao tác nào. Cậu chủ nói rõ hơn yêu cầu nhé.');
 }
});
test('an invented or stale appRef triggers fresh discovery before a confirmation preview',async()=>{
 let lookups=0,prepared=null,modelTurns=0;const contexts=[];
 const ctx={voice:false,checkAbort:s=>s?.throwIfAborted(),maxAgentSteps:4,
  listApplications:async()=>{lookups++;return [{name:'Brave Browser',appId:'Brave.App'}];},
  launchApplication:async()=>{throw Error('launch must not occur before owner confirmation');},
  prepareAction:value=>{prepared=value;return 'exact preview';},
  chat:async(messages)=>{contexts.push(messages);modelTurns++;
   if(modelTurns===1)return tool('application_launch',{appRef:'000000000000000000000000'});
   if(modelTurns===2)return tool('application_find',{query:'Brave Browser'});
   const inventory=messages.findLast(m=>m.role==='tool'&&m.content.includes('Brave Browser'));
   assert.ok(inventory,'fresh inventory must be passed back before launch proposal');
   const appRef=JSON.parse(inventory.content).matches[0].appRef;
   return tool('application_launch',{appRef});
  }};
 assert.equal(await runToolAgent('Mở Brave Browser',[],ctx),'exact preview');
 assert.equal(modelTurns,3);assert.equal(lookups,1);assert.equal(prepared.args.application,'Brave Browser');
 assert.equal(typeof prepared.execute,'function');
});
test('web agent verifies a ranked search source before answering',async()=>{
 const seen=[];const accesses=[];const evidence=[];const ctx={onEvidence:item=>evidence.push(item),
  checkAbort:s=>s?.throwIfAborted(),maxAgentSteps:3,
  webAccess:{search:async query=>{accesses.push(['search',query]);return {results:[{title:'Source',url:'https://example.test/fact'}]};},fetch:async url=>{accesses.push(['fetch',url]);return {url,title:'Source',text:'The verified value is 42.'};},snapshot:async()=>({}),followLink:async()=>({})},
  chat:async(messages,opts)=>{seen.push({messages,opts});if(seen.length===1)return tool('web_search',{query:'the verified value'});assert.ok(messages.some(m=>m.role==='tool'&&m.content.includes('The verified value is 42.')));return say('The source states 42. https://example.test/fact');}
 };
 assert.match(await runToolAgent('Search the web for the value and verify it from the source.',[],ctx),/The source states 42\.[\s\S]*\[Source\]\(https:\/\/example\.test\/fact\)/);
 assert.deepEqual(accesses,[['search','the verified value'],['fetch','https://example.test/fact']]);
 assert.deepEqual(seen[0].opts.tools.map(t=>t.function.name),['web_search','web_fetch','browser_open','browser_follow_link']);
 assert.ok(seen[1].messages.some(m=>m.role==='tool'&&m.content.includes('example.test/fact')));
 assert.deepEqual(evidence.map(x=>({tool:x.tool,category:x.category,readOnly:x.readOnly})),[{tool:'web_search',category:'web',readOnly:true},{tool:'web_fetch',category:'web',readOnly:true}]);
});
test('web final answer streams and carries only fetched source references',async()=>{
 const chunks=[];let modelCalls=0,streamCalls=0;
 const ctx={checkAbort:s=>s?.throwIfAborted(),maxAgentSteps:1,maxWebAgentSteps:2,onChunk:t=>chunks.push(t),
  webAccess:{search:async()=>({results:[{title:'Ranked Source',url:'https://example.test/verified'}]}),fetch:async url=>({url,title:'Fetched Source',text:'Verified evidence.'})},
  chat:async(_messages,opts)=>{modelCalls++;assert.ok(opts.tools.some(t=>t.function.name==='web_search'));return tool('web_search',{query:'evidence'});},
  chatStream:async(messages,opts)=>{streamCalls++;assert.ok(messages.some(m=>m.role==='tool'&&m.content.includes('Verified evidence.')));opts.onChunk('Verified conclusion. https://example.test/verified');return 'Verified conclusion. https://example.test/verified';}
 };
 const answer=await runToolAgent('Search the web for the evidence.',[],ctx);
 assert.match(answer,/Verified conclusion\.[\s\S]*\[Fetched Source\]\(https:\/\/example\.test\/verified\)/);
 assert.equal(modelCalls,1);assert.equal(streamCalls,1);assert.match(chunks.join(''),/Verified conclusion\.[\s\S]*example\.test\/verified/);
});
test('agent receives streamed structured tool calls without exposing model preamble or arguments',async()=>{
 const visible=[];let streamed=0,continued=0;
 const ctx={checkAbort:s=>s?.throwIfAborted(),maxAgentSteps:3,onChunk:t=>visible.push(t),
  webAccess:{search:async()=>({results:[{title:'Source',url:'https://example.test/fact'}]}),fetch:async url=>({url,title:'Source',text:'Verified page fact.'})},
  chatCompletionStream:async(_messages,opts)=>{streamed++;assert.ok(opts.tools.some(t=>t.function.name==='web_search'));return {content:'private progress should stay hidden',tool_calls:[call('web_search',{query:'fact'})],finishReason:'tool_calls'};},
  chat:async messages=>{continued++;assert.ok(messages.some(m=>m.role==='tool'&&m.content.includes('Verified page fact.')));return say('Verified. https://example.test/fact');}
 };
 const answer=await runToolAgent('Search the web for a fact.',[],ctx);
 assert.equal(streamed,1);assert.equal(continued,1);assert.equal(visible.some(x=>x.includes('private progress')),false);assert.match(answer,/https:\/\/example\.test\/fact/);
});
test('a search result is not presented as verified until Web Fetch reads a source',async()=>{
 const steps=[],access=[];const ctx={checkAbort:s=>s?.throwIfAborted(),maxAgentSteps:4,
  webAccess:{search:async q=>{access.push('search');return {results:[{title:'Source',url:'https://example.test/fact'}]};},fetch:async url=>{access.push('fetch');return {url,title:'Source',text:'Verified fact.'};}},
  chat:async(messages,opts)=>{const names=opts.tools.map(t=>t.function.name);steps.push(names);if(steps.length===1)return tool('web_search',{query:'fact'});assert.ok(messages.some(m=>m.role==='tool'&&m.content.includes('Verified fact.')));return say('The source verifies the fact. https://example.test/fact');}
 };
 assert.match(await runToolAgent('Search the web for the fact.',[],ctx),/^The source verifies the fact\.[\s\S]*example\.test\/fact/);
 assert.deepEqual(access,['search','fetch']);
});
test('web answers with unverified direct links are withheld and replaced by verified source references',async()=>{
 const ctx={checkAbort:s=>s?.throwIfAborted(),maxAgentSteps:3,
  webAccess:{search:async()=>({results:[{title:'Verified source',url:'https://example.test/verified'}]}),fetch:async url=>({url,title:'Verified source',text:'Verified page text.'})},
  chat:async(_messages,opts)=>opts.tools.some(t=>t.function.name==='web_search')?tool('web_search',{query:'fact'}):say('Claim with an invented citation: https://fake.invalid/page')
 };
 const answer=await runToolAgent('Search the web for a fact.',[],ctx);
 assert.match(answer,/chưa thể xác minh các trích dẫn/iu);assert.match(answer,/https:\/\/example\.test\/verified/);assert.doesNotMatch(answer,/fake\.invalid/);
});
test('web citation repair reuses fetched evidence and only accepts exact verified URLs',async()=>{
 const url='https://example.test/verified';let calls=0,fetches=0;
 const ctx={checkAbort:s=>s?.throwIfAborted(),maxAgentSteps:3,
  webAccess:{search:async()=>({results:[{title:'Verified source',url}]}),fetch:async target=>{fetches++;return {url:target,title:'Verified source',text:'The page confirms the measured value is 42.'};}},
  chat:async(messages,opts)=>{calls++;if(calls===1)return tool('web_search',{query:'measured value'});if(calls===2){assert.ok(messages.some(m=>m.role==='tool'&&m.content.includes('measured value is 42')));return say('The measured value is 42. https://invented.invalid/');}assert.deepEqual(opts.tools,[]);assert.match(messages.at(-1).content,/Citation verification rejected/);return say('The measured value is 42. https://example.test/verified');}
 };
 const answer=await runToolAgent('Search the web for the measured value.',[],ctx);
 assert.match(answer,/The measured value is 42/);assert.match(answer,/https:\/\/example\.test\/verified/);assert.doesNotMatch(answer,/invented\.invalid/);assert.equal(calls,3);assert.equal(fetches,1);
});
test('web agent honors its bounded multi-source step budget without raising the general budget',async()=>{
 const accesses=[];let turns=0;const ctx={checkAbort:s=>s?.throwIfAborted(),maxAgentSteps:3,maxWebAgentSteps:4,
  webAccess:{search:async()=>{accesses.push('search');return {results:[{url:'https://example.test/one'},{url:'https://example.test/two'},{url:'https://example.test/three'}]};},fetch:async url=>{accesses.push(url);return {url,title:'Source',text:`Verified content from ${url}.`};}},
  chat:async(messages,opts)=>{turns++;if(turns===1)return tool('web_search',{query:'three sources'});if(turns===2){assert.equal(opts.tools.length>0,true);return tool('web_fetch',{url:'https://example.test/two'});}if(turns===3){assert.equal(opts.tools.length>0,true);return tool('web_fetch',{url:'https://example.test/three'});}assert.equal(opts.tools.length,0);assert.ok(messages.some(m=>m.role==='tool'&&m.content.includes('/three')));return say('The request is complete from verified sources. https://example.test/one https://example.test/two https://example.test/three');}
 };
 assert.match(await runToolAgent('Search and compare three sources.',[],ctx),/The request is complete from verified sources\.[\s\S]*example\.test\/three/);
 assert.deepEqual(accesses,['search','https://example.test/one','https://example.test/two','https://example.test/three']);
 assert.equal(turns,4);
});
test('web search prefetches the requested number of ranked pages within the local budget',async()=>{
 const urls=Array.from({length:5},(_,i)=>`https://example.test/project-${i+1}`);const fetched=[];let turns=0;const finalOptions=[];
 const ctx={checkAbort:s=>s?.throwIfAborted(),maxAgentSteps:3,maxWebAgentSteps:8,
  webAccess:{search:async()=>({results:urls.map((url,i)=>({title:`Project ${i+1}`,url}))}),fetch:async url=>{fetched.push(url);return {url,title:'Verified project',text:`Grounded project details for ${url}.`};}},
  chat:async(messages,opts)=>{turns++;if(turns===1)return tool('web_search',{query:'local projects'});finalOptions.push(opts);for(const url of urls)assert.ok(messages.some(m=>m.role==='tool'&&m.content.includes(url)));return say('I found five entries. '+urls.join(' '));}
 };
 const answer=await runToolAgent('Search for 5 local project pages.',[],ctx);
 assert.deepEqual(fetched,urls);assert.equal(turns,2);assert.equal(finalOptions[0].allowContextBudget,true);assert.equal(finalOptions[0].maxTokens,1024);assert.match(answer,/I found five entries/);assert.match(answer,/example\.test\/project-5/);
});
test('web search abstains when the ranked public source cannot be fetched',async()=>{
 let calls=0,fetches=0;const ctx={checkAbort(){},maxAgentSteps:4,webAccess:{search:async()=>({results:[{url:'https://example.test'}]}),fetch:async()=>{fetches++;throw Error('unavailable');}},
  chat:async(_messages,opts)=>{calls++;return tool('web_search',{query:'fact'});}};
 const answer=await runToolAgent('Search the web for the fact.',[],ctx);
 assert.match(answer,/không đọc được nội dung nguồn/i);
 assert.equal(calls,1);
 assert.equal(fetches,1);
});
test('long fetched page text is bounded before it enters model context',async()=>{
 let finalMessages=[];const ctx={checkAbort:s=>s?.throwIfAborted(),maxAgentSteps:3,
  webAccess:{search:async()=>({results:[{title:'Source',url:'https://example.test/long'}]}),fetch:async url=>({url,title:'Source',text:'x'.repeat(12000)})},
  chat:async(messages)=>{if(!finalMessages.length){finalMessages=messages;return tool('web_search',{query:'long source'});}finalMessages=messages;return say('The source was read. https://example.test/long');}};
 assert.match(await runToolAgent('Search the web for this source.',[],ctx),/^The source was read\.[\s\S]*example\.test\/long/);
 const payload=finalMessages.find(m=>m.role==='tool'&&m.content.includes('Source text truncated'))?.content;
 assert.ok(payload);
 assert.ok(payload.length<12000);
});
test('Vietnamese search over a named external source exposes Web Search without a website-specific rule',async()=>{
 const seen=[];const calls=[];const ctx={checkAbort:s=>s?.throwIfAborted(),maxAgentSteps:3,
  webAccess:{search:async query=>{calls.push(['search',query]);return {results:[{title:'Project source',url:'https://github.test/project',snippet:'A local AI project.'}]};},fetch:async url=>{calls.push(['fetch',url]);return {url,title:'Project source',text:'A local AI project.'};}},
  chat:async(messages,opts)=>{seen.push({tools:opts.tools.map(t=>t.function.name),messages});if(seen.length===1)return tool('web_search',{query:'local AI projects'});assert.ok(messages.some(m=>m.role==='tool'&&m.content.includes('A local AI project.')));return say('Tôi tìm thấy nguồn GitHub về dự án AI local. https://github.test/project');}
 };
 assert.match(await runToolAgent('Tìm 5 dự án AI Local trên GitHub',[],ctx),/nguồn GitHub/);
 assert.ok(seen[0].tools.includes('web_search'));
 assert.deepEqual(calls,[['search','local AI projects'],['fetch','https://github.test/project']]);
});
test('clock uses actual local tool result with zero inference calls',async()=>{
  let executions=0;const context={wantsTime:true,checkAbort:s=>s?.throwIfAborted(),getTime:()=>{executions++;return {time:'12:00',timezone:'test'};},chat:async()=>{throw Error('clock questions do not call the model');}};
  assert.match(await runToolAgent('Hôm nay là ngày bao nhiêu?',[],context),/12:00/);
  assert.equal(executions,1);
});
test('unified read-only tool result is passed back to model without tool access',async()=>{
  const calls=[];const context={checkAbort:s=>s?.throwIfAborted(),readFile:async()=> 'DATA_TEST',chat:async(messages,opts)=>{calls.push({messages,opts});return calls.length===1?tool('read_text_file',{path:'a.txt'}):say('Nội dung: DATA_TEST');}};
  assert.equal(await runToolAgent('Đọc file a.txt',[],context),'Nội dung: DATA_TEST');assert.equal(calls.length,2);assert.deepEqual(calls[1].opts.tools.map(t=>t.function.name),['read_text_file']);assert.equal(calls[1].messages.findLast(m=>m.role==='tool').content,'DATA_TEST');assert.match(calls[1].messages.at(-1).content,/Continue the original request/);
});
test.after(()=>{fs.rmSync(root,{recursive:true,force:true});mock.restoreAll();});

 test('context-isolated retry executes a registered tool once',async()=>{
  const history=[{role:'user',content:'Xin chào'},{role:'assistant',content:'Chào cậu chủ'}];
  let executions=0;const calls=[];
  const context={checkAbort:s=>s?.throwIfAborted(),getTime:()=>{executions++;return {time:'12:00',timezone:'test'};},chat:async(messages,opts)=>{calls.push({messages,opts});return calls.length===1?say('Tôi chưa rõ'):tool('get_time',{});}};
  assert.match(await runToolAgent('Xem giờ hiện tại',history,context),/12:00/);
  assert.equal(calls.length,2);assert.equal(calls[1].messages.length,2);
  assert.equal(executions,1);
 });
 test('retry does not force a tool or execute fabricated payload',async()=>{
  const history=[{role:'user',content:'Xin chào'}];
  reset(body=>body.messages.length>2?say('Tôi chưa rõ'):tool('create_note',{text:'invented payload'}));
  const before=files(); assert.match(await runAgent('Lưu ghi chú: actual payload',history,false),/chưa thực hiện/i);
  assert.equal(requests.length,2); assert.deepEqual(files(),before);
 });
 test('negation and ordinary conversation never retry',async()=>{
  const history=[{role:'user',content:'Xin chào'}];
  for(const input of ['Đừng mở Notepad','Xin chào']){
   reset(say('Tôi hiểu.')); await runAgent(input,history,false); assert.equal(requests.length,1); assert.equal(launches.length,0);
  }
 });
test('actual runAgent routes approved task through verified local file executor, without inference during execution',async()=>{
  fs.writeFileSync(path.join(root,'task-fixture.txt'),'source content');
  reset(say(JSON.stringify([{op:'read',path:'task-fixture.txt'},{op:'create',name:'task-result.txt',from:1}])));
  const preview=await runAgent('Tác vụ: Đọc task-fixture.txt rồi sao chép nguyên vào task-result.txt',[],false);
  const approval=preview.match(/Xác nhận tác vụ [a-f0-9]{16}/)?.[0];assert.ok(approval,preview);
  const output=path.join(root,'task_outputs','task-result.txt');assert.equal(fs.existsSync(output),false);
  assert.equal(requests.length,1);assert.equal(requests[0].body.tools,undefined);
  assert.match(await runAgent(approval,[],false),/hoàn tất 2\/2/);assert.equal(fs.readFileSync(output,'utf8'),'source content');assert.equal(requests.length,1);
});
test('ordinary turn clears pending task, cannot confirm stale authorization',async()=>{
 reset(say('Xin chào'));const preview=await runAgent('Tác vụ: [{"op":"read","path":"task-fixture.txt"},{"op":"create","name":"stale.txt","from":1}]',[],false);
 const approval=preview.match(/Xác nhận tác vụ [a-f0-9]{16}/)?.[0];assert.ok(approval);
 await runAgent('Xin chào',[],false);assert.match(await runAgent(approval,[],false),/Không có kế hoạch/);assert.equal(fs.existsSync(path.join(root,'task_outputs','stale.txt')),false);
});

test('conversation summary uses recent turns without memory lookup',async()=>{
  const history=[{role:'user',content:'Giải thích RAM và VRAM'},{role:'assistant',content:'RAM và VRAM là hai loại bộ nhớ.'}];
  reset(say('Chúng ta vừa trao đổi về RAM và VRAM.'));
  assert.match(await runAgent('Tóm tắt những gì chúng ta vừa nói.',history,true),/RAM và VRAM/);
  assert.equal(requests.length,1);
  assert.ok(requests[0].body.messages.some(m=>m.content==='Giải thích RAM và VRAM'));
  assert.equal(requests[0].body.tools,undefined);
  assert.doesNotMatch(requests[0].body.messages[0].content,/Dữ liệu bộ nhớ dài hạn tham khảo/);
});
test('memory fallback retrieves once before inference and preserves context',async()=>{
  const history=[{role:'user',content:'Chào Ben'},{role:'assistant',content:'Chào cậu chủ'}];
  const calls=[];let recalls=0;
  const ctx={checkAbort:s=>s?.throwIfAborted(),memoryQuestion:()=>true,peekMemory:async()=>[],recallMemory:async()=>{recalls++;return [{text:'User likes tea',file:'preferences.md'}];},chat:async(messages,opts)=>{calls.push({messages,opts});return say('Cậu chủ thích trà.');}};
  assert.equal(await runToolAgent('Tôi thích uống gì?',history,ctx),'Cậu chủ thích trà.');
  assert.equal(calls.length,1);assert.equal(recalls,1);
  assert.match(calls[0].messages[0].content,/User likes tea/);
  assert.deepEqual(calls[0].messages.slice(1,-1),history);
  assert.deepEqual(calls[0].opts.tools,[]);
});
test('conversation prompts share compact persona; voice uses spoken phrasing without a fixed length rule',async()=>{
  const {makePrompt}=require('../tool_agent');
  for (const voice of [false,true]) {
    const prompt=makePrompt({voice},[{text:'A stored fact'}]);
    assert.match(prompt,/A stored fact/);
    assert.match(prompt,/Dùng lịch sử khi người dùng tham chiếu rõ/);
    assert.match(prompt,/không suy ra quan hệ nhân quả từ chủ đề trước/);
    assert.match(prompt,/câu đơn giản đáp gọn/i);
    assert.match(prompt,/Trả lời cùng ngôn ngữ với yêu cầu gần nhất/i);
    assert.match(prompt,/Đại từ tôi trong lời cậu chủ chỉ cậu chủ; chỉ nói về trạng thái của Ben khi cậu chủ hỏi Ben/i);
    assert.doesNotMatch(prompt,/Ví dụ về cách diễn đạt|trả lời tối đa 1.?3 câu|mọi câu trả lời phải ngắn/);
    assert.doesNotMatch(makePrompt({voice},[],'select'),/Ben là trợ lý riêng|Ví dụ về cách diễn đạt/);
  }
  const history=[{role:'user',content:'Explain caching'},{role:'assistant',content:'**Cache** stores data.'}];
  const calls=[];const ctx={voice:true,checkAbort:s=>s?.throwIfAborted(),chat:async(messages,opts)=>{calls.push({messages,opts});return say('Tôi đây, cậu chủ.');}};
  assert.equal(await runToolAgent('Còn TTL của cache thì sao?',history,ctx),'Tôi đây, cậu chủ.');
  assert.deepEqual(calls[0].messages.slice(1,-1),history);
  assert.match(calls[0].messages[0].content,/Khi nói/);
  assert.match(calls[0].messages[0].content,/xưng tôi, gọi (?:cậu chủ|người dùng là cậu chủ)/i);
  assert.match(calls[0].messages[0].content,/không dùng Markdown/i);
  assert.match(calls[0].messages[0].content,/Xưng tôi/);
  assert.deepEqual(calls[0].opts.tools,[]);
  assert.equal(calls.length,1);
});
test('ordinary conversation omits unrelated history but keeps a referenced follow-up',async()=>{
  const history=[{role:'user',content:'Trời đang mưa to, ra ngoài tôi nên mang gì?'},{role:'assistant',content:'Nên mang áo mưa và giày chống trơn trượt.'}];
  const calls=[];const ctx={checkAbort:s=>s?.throwIfAborted(),chat:async(messages,opts)=>{calls.push({messages,opts});return say('Tôi hiểu.');}};
  await runToolAgent('Tôi hơi mệt hôm nay.',history,ctx);
  assert.deepEqual(calls[0].messages.slice(1,-1),[]);
  await runToolAgent('Còn giày thì sao?',history,ctx);
  assert.deepEqual(calls[1].messages.slice(1,-1),history);
  assert.equal(calls.length,2);
});
test('recent summary never peeks or recalls memory even when classifier matches',async()=>{
  const ctx={voice:true,checkAbort(){},memoryQuestion:()=>true,peekMemory:async()=>{throw Error('unexpected peek');},recallMemory:async()=>{throw Error('unexpected recall');},chat:async(messages,opts)=>{assert.deepEqual(opts.tools,[]);return say('Vừa trao đổi về RAM.');}};
  let peeks=0,recalls=0;
  ctx.peekMemory=async()=>{peeks++;return [];};ctx.recallMemory=async()=>{recalls++;return [];};
  assert.match(await runToolAgent('Tóm tắt những gì chúng ta vừa nói.',[{role:'user',content:'RAM là gì?'}],ctx),/RAM/);
  assert.equal(peeks,0);assert.equal(recalls,0);
});
test('relevant memory evidence reaches initial model request without tool call or extra inference',async()=>{
  const calls=[];let peeks=0;
  const ctx={checkAbort:s=>s?.throwIfAborted(),peekMemory:async()=>{peeks++;return [{text:'Project Atlas uses SQLite',file:'projects.md',line:2}];},chat:async(messages,opts)=>{calls.push({messages,opts});return say('Atlas sử dụng SQLite.');}};
  assert.equal(await runToolAgent('Dự án Atlas dùng gì?',[],ctx),'Atlas sử dụng SQLite.');
  assert.equal(peeks,1);assert.equal(calls.length,1);assert.match(calls[0].messages[0].content,/Project Atlas uses SQLite/);
});
test('style diagnostics flag drift but preserve quoted pronouns and bilingual replies',()=>{
  const {styleWarnings}=require('../tool_agent');
  assert.ok(styleWarnings('Chào ông','Mình đây.',true).includes('possible_pronoun_drift'));
  assert.ok(styleWarnings('Chào cậu chủ','Tớ nghe đây.',true).includes('possible_pronoun_drift'));
  assert.ok(styleWarnings('Hôm nay tôi thấy thế nào?','Tôi thấy bình thường, cảm ơn bạn hỏi.',true).includes('possible_pronoun_drift'));
  assert.ok(styleWarnings('Nói chuyện khác đi','What would you like to discuss?',true).includes('possible_language_drift'));
  assert.ok(styleWarnings('Giải thích','**Cache**',true).includes('spoken_markdown'));
  assert.deepEqual(styleWarnings('Trích lời','Cô ấy nói “Mình ổn.”',true),[]);
  assert.deepEqual(styleWarnings('What is cache?','It stores frequently accessed data.',true),[]);
});

test('computer routing distinguishes a read of open windows from a request to open or click',()=>{
  const {requestedComputer,apparentAction,unsupportedClaim,makePrompt}=require('../tool_agent');
  assert.equal(requestedComputer('Liệt kê các cửa sổ ứng dụng đang mở.'),false);
  assert.equal(requestedComputer('Which applications are open?'),false);
  assert.equal(requestedComputer('Hãy mở Calculator.'),true);
  assert.equal(requestedComputer('Please click the Save Draft button.'),true);
  assert.equal(apparentAction('Ben mở brev, rồi mở YouTube.'),true);
  assert.equal(requestedComputer('Ben mở brev, rồi mở YouTube.'),true);
  assert.equal(unsupportedClaim('Ben vừa mở Brevo, rồi mở YouTube.'),true);
  assert.equal(unsupportedClaim('Các thành phần đã ghi nhận gồm Node.js và SQLite.'),false);
  assert.match(makePrompt({wantsComputer:true}),/inspect open windows.*inspect semantic controls.*windowRef.*structured tools/s);
  assert.doesNotMatch(makePrompt({wantsComputer:false}),/Computer UI:/);
});

test('addressed voice action with an unsupported claim is never reported as completed',async()=>{
 let calls=0;
 const {requestedComputer}=require('../tool_agent');
 const command='Ben mo brev, roi mo YouTube.';
 assert.equal(requestedComputer(command),true);
  const answer=await runToolAgent(command,[{role:'user',content:'Tôi đang làm việc.'},{role:'assistant',content:'Tôi hiểu.'}],{voice:true,checkAbort(){},maxTokens:64,
  chat:async()=>{calls++;return {content:'Ben vua mo Brevo, roi mo YouTube. Co chuyen gi xay ra khong?',tool_calls:[],finishReason:'stop'};}});
 assert.equal(calls,2,'one bounded retry may ask for a structured action');
  assert.match(answer,/chưa thực hiện/i);
});

test('memory gate abstains without generation when a private question lacks admitted facts',async()=>{
 for(let i=0;i<3;i++){
  let model=0,recall=0;
  const ctx={voice:true,checkAbort(){},memoryQuestion:()=>true,peekMemory:async()=>[],recallMemory:async()=>{recall++;return [];},chat:async()=>{model++;throw Error('unexpected generation');}};
  assert.match(await runToolAgent('Dự án chưa biết dùng công nghệ gì?',[],ctx),/chưa tìm thấy/i);
  assert.equal(model,0);assert.equal(recall,1);
 }
});
test('self-state questions without user evidence do not let Qwen invent current feelings',async()=>{
 const {isMemoryQuestion,validateRetrievalEvidence,insufficientMemoryAnswer}=require('../../jarvis_v7');
 for(const voice of [false,true]){
  let model=0,recalls=0;
  const ctx={voice,checkAbort(){},memoryQuestion:isMemoryQuestion,validateMemoryEvidence:validateRetrievalEvidence,insufficientMemoryAnswer,
   peekMemory:async()=>[],recallMemory:async()=>{recalls++;return [];},chat:async()=>{model++;throw Error('self-state answer must be evidence-gated');}};
  const answer=await runToolAgent('Hôm nay tôi thấy thế nào?',[],ctx);
  assert.match(answer,/chưa tìm thấy thông tin đủ liên quan/i);assert.equal(model,0);assert.equal(recalls,1);
 }
});
test('memory gate rejects related facts that do not answer the requested relation',async()=>{
 const {validateRetrievalEvidence}=require('../../jarvis_v7');
 for(let i=0;i<3;i++){
  let model=0,recall=0;
  const fact={file:'projects.md',line:1,text:'Atlas sử dụng SQLite và Python, chạy local.'};
  const ctx={checkAbort(){},memoryQuestion:()=>true,validateMemoryEvidence:validateRetrievalEvidence,peekMemory:async()=>[fact],recallMemory:async()=>{recall++;return [fact];},chat:async()=>{model++;throw Error('unexpected generation');}};
  assert.match(await runToolAgent('Tại sao chúng ta chọn chạy local?',[],ctx),/chưa tìm thấy/i);
  assert.equal(model,0);assert.equal(recall,1);
 }
});
test('known private facts and ordinary knowledge still reach the model',async()=>{
 for(let i=0;i<3;i++){
  let model=0,recall=0;
  const ctx={checkAbort(){},memoryQuestion:q=>q.includes('dự án'),peekMemory:async q=>q.includes('dự án')?[{file:'projects.md',text:'Atlas dùng SQLite.'}]:[],recallMemory:async()=>{recall++;return [];},chat:async(messages,opts)=>{model++;assert.deepEqual(opts.tools,[]);return say('Đáp án kiểm thử.');}};
  assert.equal(await runToolAgent('Công nghệ của dự án là gì?',[],ctx),'Đáp án kiểm thử.');
  assert.equal(await runToolAgent('Ai phát triển iPhone đầu tiên?',[],ctx),'Đáp án kiểm thử.');
  assert.equal(model,2);assert.equal(recall,0);
 }
});
