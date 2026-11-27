'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createTaskWorkflow,validatePlan,createVerified,preflightOutputs}=require('../task_workflow');
const base=[{op:'read',path:'seed.txt'},{op:'create',name:'result.txt',from:1}];
const request='Tác vụ: '+JSON.stringify(base);
const id='a123456789abcdef';
const approval='Xác nhận tác vụ '+id;
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'ben-task-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.writeFile(path.join(root,'seed.txt'),'DATA42\nTiếng Việt');
 let time=0;const calls=[];const workflow=createTaskWorkflow({clock:()=>time,token:()=>id});
 const ctx={checkAbort:s=>s?.throwIfAborted(),read:async p=>{calls.push('read');return fs.readFile(path.join(root,p),'utf8');},create:async(n,text)=>{calls.push('create');return createVerified(root,n,text);},preflight:plan=>preflightOutputs(root,plan),chat:async()=>{calls.push('chat');return {content:JSON.stringify(base)};}};
 return {root,calls,workflow,ctx,advance:ms=>time+=ms,handle:(s)=>workflow.handle(s,ctx),output:path.join(root,'task_outputs','result.txt')};
}
test('task previews model plan without reading or writing, then executes exact approved plan and verifies data',async t=>{
 const f=await fixture(t);const preview=await f.handle('Tác vụ: Đọc seed.txt rồi sao chép vào result.txt');
 assert.match(preview,/Kế hoạch chưa thực hiện/);assert.match(preview,new RegExp(approval));assert.deepEqual(f.calls,['chat']);await assert.rejects(fs.stat(f.output),{code:'ENOENT'});
 assert.match(await f.handle(approval),/hoàn tất 2\/2/);assert.equal(await fs.readFile(f.output,'utf8'),'DATA42\nTiếng Việt');assert.deepEqual(f.calls,['chat','read','create']);
 assert.match(await f.handle(approval),/Không có kế hoạch/);assert.equal(f.calls.length,3);
});
test('structured task works without inference and approval token expires',async t=>{const f=await fixture(t);await f.handle(request);f.advance(300000);assert.match(await f.handle(approval),/Không có kế hoạch/);assert.deepEqual(f.calls,[]);});
test('wrong token and cancellation invalidate plan',async t=>{const f=await fixture(t);await f.handle(request);await f.handle('Xác nhận tác vụ 0000000000000000');assert.match(await f.handle(approval),/Không có kế hoạch/);await f.handle(request);await f.handle('Hủy tác vụ');assert.match(await f.handle(approval),/Không có kế hoạch/);assert.deepEqual(f.calls,[]);});
test('voice cannot authorize task writes',async t=>{const f=await fixture(t);await f.handle(request);f.ctx.voice=true;assert.match(await f.handle(approval),/cửa sổ Chat/);assert.deepEqual(f.calls,[]);});
test('task plan rejects unsupported operations, traversal, unsafe filenames, forward references and read after write',()=>{
 for(const plan of [[{op:'read',path:'../secret.txt'},base[1]],[base[0],{op:'create',name:'../x.txt',from:1}],[base[0],{op:'create',name:'CON.txt',from:1}],[base[0],{op:'create',name:'x.txt',from:2}],[base[0],{op:'delete',name:'x.txt'}],[base[0],base[1],base[0]],[base[0],base[1],{...base[1],name:'RESULT.txt'}],[{op:'read',path:'C:\\secret.txt'},base[1]]])assert.throws(()=>validatePlan(plan));
});
test('preflight and exclusive writes never overwrite existing files',async t=>{const f=await fixture(t);await createVerified(f.root,'result.txt','old');await f.handle(request);assert.match(await f.handle(approval),/0\/2 bước đã xác nhận/);assert.equal(await fs.readFile(f.output,'utf8'),'old');await assert.rejects(createVerified(f.root,'result.txt','new'),{code:'EEXIST'});assert.deepEqual(f.calls,[]);});
test('failed write reports partial state and never retries',async t=>{const f=await fixture(t);const plan=[...base,{op:'create',name:'second.txt',from:1}];await f.handle('Tác vụ: '+JSON.stringify(plan));const create=f.ctx.create;f.ctx.create=async(n,x)=>{if(n==='second.txt')throw Error('test failure');return create(n,x);};const result=await f.handle(approval);assert.match(result,/2\/3 bước đã xác nhận/);assert.match(result,/Bước 3 chưa xác nhận/);assert.equal(await fs.readFile(f.output,'utf8'),'DATA42\nTiếng Việt');});
test('abort between read and write prevents mutation',async t=>{const f=await fixture(t);const controller=new AbortController();f.ctx.signal=controller.signal;const read=f.ctx.read;f.ctx.read=async p=>{const text=await read(p);controller.abort();return text;};await f.handle(request);assert.match(await f.handle(approval),/1\/2 bước đã xác nhận/);assert.deepEqual(f.calls,['read']);await assert.rejects(fs.stat(f.output),{code:'ENOENT'});});
test('model malformed or tool-bearing plans never execute',async t=>{const f=await fixture(t);f.ctx.chat=async()=>({content:JSON.stringify(base),tool_calls:[{}]});assert.match(await f.handle('Tác vụ: sao chép file'),/Chưa thực hiện/);assert.match(await f.handle(approval),/Không có kế hoạch/);assert.deepEqual(f.calls,[]);});
test('bounded reader rejects invalid UTF-8 and oversized files, preserves BOM',async t=>{
 const f=await fixture(t);const {readBoundedText}=require('../task_workflow');const p=path.join(f.root,'source.txt');
 await fs.writeFile(p,'\uFEFFXin chào');assert.equal(await readBoundedText(p),'\uFEFFXin chào');
 await fs.writeFile(p,Buffer.from([0xff]));await assert.rejects(readBoundedText(p));
 await fs.writeFile(p,Buffer.alloc(20001));await assert.rejects(readBoundedText(p),/quá lớn/);
});
test('output directory symlink is rejected without external writes',async t=>{
 const f=await fixture(t);const other=await fs.mkdtemp(path.join(os.tmpdir(),'ben-task-other-'));t.after(()=>fs.rm(other,{recursive:true,force:true}));
 try{await fs.symlink(other,path.join(f.root,'task_outputs'),'junction');}catch(e){if(['EPERM','EACCES','ENOSYS'].includes(e.code)){t.skip('Symlink permission unavailable');return;}throw e;}
 await f.handle(request);assert.match(await f.handle(approval),/0\/2 bước đã xác nhận/);assert.deepEqual(await fs.readdir(other),[]);
});
