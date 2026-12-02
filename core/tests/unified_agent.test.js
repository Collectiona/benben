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
 const {requestedWeb,selectRoute}=require('../tool_agent');
 assert.equal(requestedWeb('Tim kiem tren Internet ve tai lieu MDN'),true);
 assert.equal(requestedWeb('Internet la gi?'),false);
 const ordinary=createRegistry({});assert.equal(ordinary.tools.some(t=>t.function.name==='web_search'),false);
 const ctx={wantsWeb:true};const webRegistry=createRegistry(ctx);const route=selectRoute('Tim kiem tren Internet ve tai lieu MDN',ctx,webRegistry,[]);
 assert.deepEqual(route.tools.map(t=>t.function.name),['web_search','web_fetch','browser_open','browser_follow_link']);
});
test('web agent composes search and fetch, then answers from verified tool results',async()=>{
 const seen=[];const accesses=[];const evidence=[];const ctx={onEvidence:item=>evidence.push(item),
  checkAbort:s=>s?.throwIfAborted(),maxAgentSteps:3,
  webAccess:{search:async query=>{accesses.push(['search',query]);return {results:[{title:'Source',url:'https://example.test/fact'}]};},fetch:async url=>{accesses.push(['fetch',url]);return {url,title:'Source',text:'The verified value is 42.'};},snapshot:async()=>({}),followLink:async()=>({})},
  chat:async(messages,opts)=>{seen.push({messages,opts});return seen.length===1?tool('web_search',{query:'the verified value'}):seen.length===2?tool('web_fetch',{url:'https://example.test/fact'}):say('The source states 42.');}
 };
 assert.equal(await runToolAgent('Search the web for the value and verify it from the source.',[],ctx),'The source states 42.');
 assert.deepEqual(accesses,[['search','the verified value'],['fetch','https://example.test/fact']]);
 assert.deepEqual(seen[0].opts.tools.map(t=>t.function.name),['web_search','web_fetch','browser_open','browser_follow_link']);
 assert.ok(seen[1].messages.some(m=>m.role==='tool'&&m.content.includes('example.test/fact')));
 assert.ok(seen[2].messages.some(m=>m.role==='tool'&&m.content.includes('verified value is 42')));
 assert.deepEqual(evidence.map(x=>({tool:x.tool,category:x.category,readOnly:x.readOnly})),[{tool:'web_search',category:'web',readOnly:true},{tool:'web_fetch',category:'web',readOnly:true}]);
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
    assert.match(prompt,/câu đơn giản thì đáp đơn giản/i);
    assert.doesNotMatch(prompt,/Ví dụ về cách diễn đạt|1–3 câu|ngắn gọn/);
    assert.doesNotMatch(makePrompt({voice},[],'select'),/Ben là trợ lý riêng|Ví dụ về cách diễn đạt/);
  }
  const history=[{role:'user',content:'Explain caching'},{role:'assistant',content:'**Cache** stores data.'}];
  const calls=[];const ctx={voice:true,checkAbort:s=>s?.throwIfAborted(),chat:async(messages,opts)=>{calls.push({messages,opts});return say('Tôi đây, cậu chủ.');}};
  assert.equal(await runToolAgent('Còn TTL của cache thì sao?',history,ctx),'Tôi đây, cậu chủ.');
  assert.deepEqual(calls[0].messages.slice(1,-1),history);
  assert.match(calls[0].messages[0].content,/Khi trả lời bằng giọng nói/);
  assert.match(calls[0].messages[0].content,/xưng tôi, gọi cậu chủ tự nhiên; tránh xưng tớ hoặc mình/);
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
  assert.ok(styleWarnings('Nói chuyện khác đi','What would you like to discuss?',true).includes('possible_language_drift'));
  assert.ok(styleWarnings('Giải thích','**Cache**',true).includes('spoken_markdown'));
  assert.deepEqual(styleWarnings('Trích lời','Cô ấy nói “Mình ổn.”',true),[]);
  assert.deepEqual(styleWarnings('What is cache?','It stores frequently accessed data.',true),[]);
});

test('computer routing distinguishes a read of open windows from a request to open or click',()=>{
  const {requestedComputer,makePrompt}=require('../tool_agent');
  assert.equal(requestedComputer('Liệt kê các cửa sổ ứng dụng đang mở.'),false);
  assert.equal(requestedComputer('Which applications are open?'),false);
  assert.equal(requestedComputer('Hãy mở Calculator.'),true);
  assert.equal(requestedComputer('Please click the Save Draft button.'),true);
  assert.match(makePrompt({wantsComputer:true}),/inspect open windows.*inspect semantic controls.*windowRef.*structured tools/s);
  assert.doesNotMatch(makePrompt({wantsComputer:false}),/Computer UI:/);
});

test('memory gate abstains without generation when a private question lacks admitted facts',async()=>{
 for(let i=0;i<3;i++){
  let model=0,recall=0;
  const ctx={voice:true,checkAbort(){},memoryQuestion:()=>true,peekMemory:async()=>[],recallMemory:async()=>{recall++;return [];},chat:async()=>{model++;throw Error('unexpected generation');}};
  assert.match(await runToolAgent('Dự án chưa biết dùng công nghệ gì?',[],ctx),/chưa tìm thấy/i);
  assert.equal(model,0);assert.equal(recall,1);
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
