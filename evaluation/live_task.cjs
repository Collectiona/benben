'use strict';
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {createTaskWorkflow,createVerified,readBoundedText,preflightOutputs}=require('../core/task_workflow');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
(async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-live-task-'));
 try{
  const seed='LIVE-TASK-729\nTiếng Việt';await fs.writeFile(path.join(root,'seed.txt'),seed,'utf8');
  const adapter=createLocalModelAdapter(createConfig(path.resolve(__dirname,'..')));const workflow=createTaskWorkflow();const signal=AbortSignal.timeout(60000);let calls=0;
  const ctx={signal,checkAbort:s=>s?.throwIfAborted(),chat:async(...args)=>{calls++;return adapter.chat(...args);},read:p=>{assert.equal(p,'seed.txt');return readBoundedText(path.join(root,p));},create:(n,text)=>{assert.equal(n,'copy.txt');return createVerified(root,n,text);},preflight:plan=>preflightOutputs(root,plan)};
  const preview=await workflow.handle('Tác vụ: Đọc file seed.txt rồi tạo file copy.txt chứa nguyên văn kết quả của bước đọc, không sửa nội dung.',ctx);
  const approval=preview.match(/Xác nhận tác vụ [a-f0-9]{16}/)?.[0];assert.ok(approval,preview);
  const output=path.join(root,'task_outputs','copy.txt');await assert.rejects(fs.stat(output),{code:'ENOENT'});
  const result=await workflow.handle(approval,ctx);assert.match(result,/hoàn tất 2\/2/,result);assert.equal(await fs.readFile(output,'utf8'),seed);assert.equal(calls,1);
  assert.match(await workflow.handle(approval,ctx),/Không có kế hoạch/);
  console.log('TASK: verified=2/2 preview_no_write=true replay_blocked=true modelCalls='+calls);
  console.log('PASS live task (isolated files, real model planning, verified writes)');
 }finally{await fs.rm(root,{recursive:true,force:true});}
})().catch(e=>{console.error('FAIL live task:',e.message);process.exitCode=1;});
