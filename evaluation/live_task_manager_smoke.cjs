'use strict';
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const http=require('node:http');
const net=require('node:net');
const os=require('node:os');
const fs=require('node:fs/promises');
const path=require('node:path');
const {performance}=require('node:perf_hooks');

const root=path.resolve(__dirname,'..');
async function freePort(){const server=net.createServer();await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
function delay(ms){return new Promise(resolve=>setTimeout(resolve,ms));}
async function waitFor(fn,timeout=45000,interval=250){const end=Date.now()+timeout;while(Date.now()<end){const value=await fn();if(value)return value;await delay(interval);}throw Error('Timed out waiting for BEN state.');}
async function get(base,pathname){const r=await fetch(base+pathname,{signal:AbortSignal.timeout(5000)});return {status:r.status,data:await r.json()};}
async function post(base,pathname,body,origin=`${base}`){return fetch(base+pathname,{method:'POST',headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(120000)});}
async function start(env){
 const child=spawn(process.execPath,['app/server.js'],{cwd:root,env:{...process.env,...env},windowsHide:true,stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',b=>output=(output+b.toString('utf8')).slice(-10000));child.stderr.on('data',b=>output=(output+b.toString('utf8')).slice(-10000));
 const base=`http://127.0.0.1:${env.JARVIS_PORT}`;
 try{await waitFor(async()=>{if(child.exitCode!==null)throw Error(`BEN exited ${child.exitCode}: ${output.slice(-1200)}`);try{return (await get(base,'/api/status')).data.ready;}catch{return false;}});return {child,base,get output(){return output;}};}
 catch(error){child.kill();throw error;}
}
async function stop(child){if(child.exitCode!==null)return;child.kill();await Promise.race([new Promise(resolve=>child.once('exit',resolve)),delay(5000)]);if(child.exitCode===null)child.kill('SIGKILL');}

(async()=>{
 const started=performance.now();const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'ben-action-live-'));let activeServer=null;
 try{
  const projectDir=path.join(scratch,'empty-project');const stateDir=path.join(scratch,'task-state');await fs.mkdir(projectDir);
  const port=String(await freePort());const env={JARVIS_PORT:port,JARVIS_NO_BROWSER:'1',JARVIS_PROJECT_DIR:projectDir,JARVIS_TASK_STATE_DIR:stateDir,JARVIS_LLM_MODEL:'qwen3-4b',JARVIS_AUTO_EXTRACT:'0'};
  let server=await start(env);activeServer=server;const {base}=server;
  const page=await fetch(base+'/tasks.html');assert.equal(page.status,200);
  const script=await fetch(base+'/tasks.js');assert.equal(script.status,200);assert.match(await script.text(),/api\/tasks/);
  const csrf=await post(base,'/api/tasks',{message:'Search the web for official Node.js docs'} ,'http://attacker.invalid');assert.equal(csrf.status,403);
  const invalid=await post(base,'/api/tasks',{message:'Open calculator'});assert.equal(invalid.status,400);
  const response=await post(base,'/api/tasks',{message:'Search the web for the official Node.js documentation about AbortController and summarize it with sources.'});
  assert.equal(response.status,202);const created=(await response.json()).task;assert.equal(created.state,'queued');
  await waitFor(async()=>{const tasks=await get(base,'/api/tasks');const state=await get(base,'/api/status');return tasks.data.tasks.find(t=>t.id===created.id)?.state==='running'&&state.data.busy;},45000,50);
  await delay(100);
  const chatStart=performance.now();
  const chat=await post(base,'/api/chat-stream',{message:'What is 6 times 7? Answer briefly.'});assert.equal(chat.status,200);
  const body=await chat.text();assert.match(body,/"type":"done"/);assert.match(body,/42/);
  const chatMs=Math.round(performance.now()-chatStart);
  const final=await waitFor(async()=>{const result=await get(base,'/api/tasks');return result.data.tasks.find(t=>t.id===created.id&&['completed','unverified','failed'].includes(t.state));},120000);
  assert.equal(final.state,'completed',`background task did not verify source: ${JSON.stringify({state:final.state,error:final.error,output:server.output.slice(-1000)})}`);
  assert.ok(final.sources.length>0);assert.ok(final.attempts>=2,`background task was not preempted and resumed: ${final.attempts} attempts`);
  await stop(server.child);activeServer=null;server=await start(env);activeServer=server;
  const recovered=await get(server.base,'/api/tasks');const saved=recovered.data.tasks.find(t=>t.id===created.id);
  assert.equal(saved.state,'completed');assert.deepEqual(saved.sources,final.sources);
  console.log(JSON.stringify({pass:true,model:'qwen3-4b',csrfRejected:true,invalidTaskRejected:true,chatDuringBackgroundMs:chatMs,taskState:final.state,attempts:final.attempts,sources:final.sources.length,recoveredAfterRestart:true,elapsedMs:Math.round(performance.now()-started)}));
  await stop(server.child);activeServer=null;
 }finally{if(activeServer)await stop(activeServer.child);const tempRoot=await fs.realpath(os.tmpdir());const scratchReal=await fs.realpath(scratch);if(path.dirname(scratchReal)!==tempRoot||!path.basename(scratchReal).startsWith('ben-action-live-'))throw Error('Refusing to remove a path outside this smoke test temp directory.');await fs.rm(scratchReal,{recursive:true,force:true});}
})().catch(error=>{console.error('LIVE_TASK_MANAGER_SMOKE_FAIL',error.stack||error);process.exitCode=1;});
