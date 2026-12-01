'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {runToolAgent}=require('../tool_agent');
const call=(name,args,id='c1')=>({tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
const say=content=>({content});
function fixture(replies){const reads=[],requests=[];return {reads,requests,ctx:{checkAbort:s=>s?.throwIfAborted(),readFile:async({path})=>{reads.push(path);return path==='index.txt'?'next.txt':'DATA42';},chat:async(messages,opts)=>{requests.push({messages:[...messages],opts});return replies.shift();}}};}
test('explicit read workflow uses first result to select next tool',async()=>{const f=fixture([call('read_text_file',{path:'index.txt'}),call('read_text_file',{path:'next.txt'},'c2'),say('DATA42')]);assert.equal(await runToolAgent('Nhiều bước: Đọc index.txt rồi đọc file được chỉ định',[],f.ctx),'DATA42');assert.deepEqual(f.reads,['index.txt','next.txt']);assert.ok(f.requests[1].messages.some(m=>m.role==='tool'&&m.content==='next.txt'));assert.ok(f.requests[0].opts.tools.every(t=>t.function.name!=='create_note'));});
test('workflow rejects mutation even after a read',async()=>{const f=fixture([call('read_text_file',{path:'index.txt'}),call('create_note',{text:'bad'},'c2')]);assert.match(await runToolAgent('Nhiều bước: Đọc index.txt',[],f.ctx),/không được phép/);assert.deepEqual(f.reads,['index.txt']);});
test('workflow rejects repeated call',async()=>{const f=fixture([call('read_text_file',{path:'index.txt'}),call('read_text_file',{path:'index.txt'},'c2')]);assert.match(await runToolAgent('Nhiều bước: Đọc index.txt',[],f.ctx),/lặp lại/);assert.equal(f.reads.length,1);});
test('workflow caps reads and removes tools on last inference',async()=>{const f=fixture([1,2,3,4].map(i=>call('read_text_file',{path:i+'.txt'},'c'+i)));assert.match(await runToolAgent('Nhiều bước: Đọc các file',[],f.ctx),/vượt giới hạn/);assert.equal(f.reads.length,3);assert.deepEqual(f.requests[3].opts.tools,[]);});
test('workflow refuses negation and cannot claim completion without data',async()=>{const f=fixture([say('DATA42')]);assert.match(await runToolAgent('Nhiều bước: Đừng đọc index.txt',[],f.ctx),/chưa thực hiện/i);assert.equal(f.requests.length,0);assert.match(await runToolAgent('Nhiều bước: Đọc index.txt',[],f.ctx),/Chưa đọc dữ liệu/);});

test('explicit sequential read routes automatically without prefix',async()=>{const f=fixture([call('read_text_file',{path:'index.txt'}),call('read_text_file',{path:'next.txt'},'c2'),say('DATA42')]);assert.equal(await runToolAgent('Đọc index.txt sau đó đọc file được chỉ định',[],f.ctx),'DATA42');assert.deepEqual(f.reads,['index.txt','next.txt']);assert.ok(f.requests[0].opts.tools.every(t=>t.function.name!=='create_note'));});
test('single read keeps its one-call execution and exposes only read-only options for an optional next step',async()=>{const f=fixture([call('read_text_file',{path:'index.txt'}),say('next.txt')]);assert.equal(await runToolAgent('Đọc index.txt',[],f.ctx),'next.txt');assert.equal(f.reads.length,1);assert.deepEqual(f.requests[1].opts.tools.map(t=>t.function.name),['read_text_file']);});
test('ordinary tool request chains discovered read-only tools and conditions the next step on verified output',async()=>{
 const f=fixture([call('read_text_file',{path:'index.txt'}),call('read_text_file',{path:'next.txt'},'c2'),say('The verified document contains DATA42.')]);f.ctx.maxAgentSteps=3;
 assert.equal(await runToolAgent('Use read_text_file to inspect index.txt and follow its reference',[],f.ctx),'The verified document contains DATA42.');
 assert.deepEqual(f.reads,['index.txt','next.txt']);assert.equal(f.requests.length,3);
 assert.equal(f.requests[1].messages.findLast(m=>m.role==='tool').content,'next.txt');
 assert.equal(f.requests[1].messages.filter(m=>m.role==='assistant'&&m.tool_calls?.length).length,1);
 assert.match(f.requests[1].messages.at(-1).content,/Continue the original request/);
 assert.deepEqual(f.requests[2].opts.tools.map(t=>t.function.name),['read_text_file']);
});
test('read-only failure can adapt once to a different allowed tool argument without repeating the failed action',async()=>{
 const f=fixture([call('read_text_file',{path:'missing.txt'}),call('read_text_file',{path:'index.txt'},'c2'),say('The verified index identifies next.txt.')]);
 f.ctx.readFile=async({path})=>{f.reads.push(path);if(path==='missing.txt')throw Error('fixture failure');return 'next.txt';};
 assert.equal(await runToolAgent('Use read_text_file to inspect the missing reference and find the index',[],f.ctx),'The verified index identifies next.txt.');
 assert.deepEqual(f.reads,['missing.txt','index.txt']);
});
test('tool-free answer forwards only visible text through the stream callback',async()=>{
 const chunks=[];const ctx={checkAbort:s=>s?.throwIfAborted(),chat:async()=>{throw Error('non-stream path used');},chatStream:async(messages,{onChunk})=>{onChunk('Hello ');onChunk('there.');return 'Hello there.';},onChunk:t=>chunks.push(t)};
 assert.equal(await runToolAgent('Hello',[],ctx),'Hello there.');assert.deepEqual(chunks,['Hello ','there.']);
});
test('configured model without tool calling stops before exposing or executing capabilities',async()=>{
 const f=fixture([]);f.ctx.wantsFiles=true;f.ctx.modelCapabilities={toolCalling:false};
 assert.match(await runToolAgent('Open the project file a.txt',[],f.ctx),/không hỗ trợ tool calling/i);
 assert.equal(f.requests.length,0);assert.deepEqual(f.reads,[]);
});
