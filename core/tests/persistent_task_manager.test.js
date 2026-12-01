'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createPersistentTaskManager}=require('../persistent_task_manager');

const task='Search the web for the official Node.js cancellation docs and summarize the relevant page';
function bridgeStub({ready=false}={}){
 const calls=[];let busy=false;let pending=[];
 return {calls,get ready(){return ready;},child:{},get busy(){return busy;},
  submit(options){calls.push(options);busy=true;let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});const job={id:'bridge-'+calls.length,evidence:[],promise};pending.push({job,resolve,reject,done:()=>{busy=false;}});return job;},
  cancel(){const current=pending.at(-1);if(!current)return false;current.done();current.reject(Object.assign(Error('cancelled'),{code:'CANCELLED'}));return true;},
  next(){return pending.at(-1)}};
}
async function temp(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ben-persistent-tasks-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;}
const authorize=value=>typeof value==='string'&&value.includes('web')&&/search|find|read|summari[sz]e/i.test(value);
async function waitFor(predicate){for(let i=0;i<50;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,2));}throw Error('Condition did not become true');}

test('only explicit authorized web-read jobs can be persisted',async t=>{
 const dir=await temp(t);const bridge=bridgeStub();const manager=createPersistentTaskManager({bridge,stateDir:dir,authorize});
 await assert.rejects(manager.submit('open calculator'),/read-only web/);
 const created=await manager.submit(task);assert.equal(created.state,'queued');assert.equal(created.kind,'web_read');assert.equal((await manager.list()).length,1);
 await manager.close();
});

test('background job completes only when Core returns evidence from a read tool',async t=>{
 const dir=await temp(t);const bridge=bridgeStub({ready:true});const manager=createPersistentTaskManager({bridge,stateDir:dir,authorize});
 await manager.initialize();const created=await manager.submit(task);await manager.pump();await waitFor(()=>bridge.calls.length>0);
 const current=bridge.next();assert.equal(bridge.calls[0].priority,'background');assert.equal(bridge.calls[0].background,true);assert.equal(bridge.calls[0].interrupt,false);
 current.job.evidence=[{tool:'web_fetch',category:'web',readOnly:true,result:JSON.stringify({url:'https://example.test/cancel?tracking=private#part',title:'Source',text:'verified'})}];current.resolve('The official page says cancellation is cooperative.');current.done();
 await new Promise(resolve=>setImmediate(resolve));const result=await manager.get(created.id);
 assert.equal(result.state,'completed');assert.equal(result.verified,true);assert.deepEqual(result.sources,[{title:'Source',url:'https://example.test/cancel'}]);
 await manager.close();
});

test('empty or ungrounded model replies remain unverified',async t=>{
 const dir=await temp(t);const bridge=bridgeStub({ready:true});const manager=createPersistentTaskManager({bridge,stateDir:dir,authorize});
 await manager.initialize();const created=await manager.submit(task);await manager.pump();await waitFor(()=>bridge.calls.length>0);const current=bridge.next();current.resolve('Here is a summary.');current.done();
 await new Promise(resolve=>setImmediate(resolve));const result=await manager.get(created.id);assert.equal(result.state,'unverified');assert.equal(result.verified,false);assert.match(result.error,/evidence/);
 await manager.close();
});

test('running web-read task is queued for safe restart recovery',async t=>{
 const dir=await temp(t);const id='a0c03909-3caa-4d7b-92d1-a1a22fdc4e58';
 await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({id,kind:'web_read',input:task,state:'running',createdAt:1,updatedAt:2,attempts:1,result:null,error:null,verified:false,evidenceCount:0,evidence:[]}));
 const manager=createPersistentTaskManager({bridge:bridgeStub({ready:false}),stateDir:dir,clock:()=>123,authorize});await manager.initialize();
 const recovered=await manager.get(id);assert.equal(recovered.state,'queued');assert.equal(recovered.updatedAt,123);assert.match(recovered.error,/restart/);assert.equal(recovered.attempts,1);
 await manager.close();
});

test('cancellation of queued task is durable and terminal task can be removed explicitly',async t=>{
 const dir=await temp(t);const manager=createPersistentTaskManager({bridge:bridgeStub(),stateDir:dir,authorize});
 const created=await manager.submit(task);assert.equal(await manager.cancel(created.id),true);assert.equal((await manager.get(created.id)).state,'cancelled');
 assert.equal(await manager.remove(created.id),true);assert.equal(await manager.get(created.id),null);await manager.close();
});

test('owner cancellation aborts an active background request and persists a terminal state',async t=>{
 const dir=await temp(t);const bridge=bridgeStub({ready:true});const manager=createPersistentTaskManager({bridge,stateDir:dir,authorize});
 await manager.initialize();const created=await manager.submit(task);await manager.pump();await waitFor(()=>bridge.calls.length>0);
 assert.equal(await manager.cancel(created.id),true);
 await waitFor(async()=>['cancelled','completed','failed'].includes((await manager.get(created.id)).state));
 const result=await manager.get(created.id);assert.equal(result.state,'cancelled');assert.equal(result.verified,false);assert.equal(bridge.calls.length,1);await manager.close();
});
