'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');

const MAX_TASKS=100;
const MAX_INPUT=4000;
const MAX_RESULT=12000;
const VALID=/^[a-f0-9-]{36}$/i;

function publicTask(task){
 const {id,kind,input,state,createdAt,updatedAt,attempts,result,error,verified,evidenceCount}=task;
 return {id,kind,input,state,createdAt,updatedAt,attempts,result,error,verified,evidenceCount,sources:extractSources(task.evidence||[])};
}
function extractSources(evidence){
 const sources=[];const seen=new Set();
 for(const item of evidence){
  if(item?.category!=='web'||item?.readOnly!==true)continue;
  let value;try{value=JSON.parse(item.result);}catch{continue;}
  const candidates=item.tool==='web_search'&&Array.isArray(value.results)?value.results:[value];
  for(const row of candidates){
   if(typeof row?.url!=='string')continue;
   try{const url=new URL(row.url);if(!['http:','https:'].includes(url.protocol))continue;url.search='';url.hash='';
    const normalized=url.href;if(seen.has(normalized))continue;seen.add(normalized);sources.push({title:String(row.title||url.hostname).slice(0,200),url:normalized});if(sources.length>=10)return sources;
   }catch{}
  }
 }
 return sources;
}

function createPersistentTaskManager({bridge,stateDir,clock=Date.now,authorize=()=>false,retryMs=750}={}){
 if(!bridge||typeof bridge.submit!=='function'||typeof stateDir!=='string'||!stateDir)throw Error('Invalid persistent task manager configuration');
 const tasks=new Map();
 let started=false,stopped=false,active=null,timer=null,writeQueue=Promise.resolve();

 function schedule(delay=0){
  if(stopped||timer)return;
  timer=setTimeout(()=>{timer=null;void pump();},delay);
  timer.unref?.();
 }
 function persist(task){
  const file=path.join(stateDir,task.id+'.json');
  const temp=path.join(stateDir,'.'+task.id+'.'+crypto.randomUUID()+'.tmp');
  const data=JSON.stringify(task);
  writeQueue=writeQueue.catch(()=>{}).then(async()=>{
   await fs.writeFile(temp,data,{encoding:'utf8',flag:'wx'});
   try{await fs.rename(temp,file);}catch(error){await fs.rm(temp,{force:true});throw error;}
  });
  return writeQueue;
 }
 function safeTask(task){return publicTask(task);}
 async function initialize(){
  if(started)return;
  await fs.mkdir(stateDir,{recursive:true});
  const names=(await fs.readdir(stateDir)).filter(n=>VALID.test(n.slice(0,-5))&&n.endsWith('.json')).sort();
  for(const name of names){
   try{
    const full=path.join(stateDir,name);const stat=await fs.lstat(full);
    if(!stat.isFile()||stat.isSymbolicLink())continue;
    const task=JSON.parse(await fs.readFile(full,'utf8'));
    if(task.id!==name.slice(0,-5)||task.kind!=='web_read'||!authorize(task.input)||!['queued','running','completed','unverified','failed','cancelled'].includes(task.state))continue;
    if(task.state==='running'){task.state='queued';task.updatedAt=clock();task.error='Interrupted by restart; safe read-only work will be retried.';await persist(task);}
    tasks.set(task.id,task);
   }catch{}
  }
  started=true;
  schedule();
 }
 async function pump(){
  if(!started||stopped||active)return;
  const task=[...tasks.values()].filter(x=>x.state==='queued').sort((a,b)=>a.createdAt-b.createdAt)[0];
  if(!task)return;
  if(!bridge.ready||!bridge.child||bridge.busy){schedule(retryMs);return;}
  active=task;task.state='running';task.attempts++;task.updatedAt=clock();task.error=null;
  try{await persist(task);}catch(error){task.state='failed';task.error='Could not persist task state.';active=null;return;}
  let job;
  try{job=bridge.submit({text:task.input,voice:false,stream:false,priority:'background',interrupt:false,background:true});}
  catch(error){task.state='queued';task.error=String(error.message||error).slice(0,500);task.updatedAt=clock();active=null;await persist(task).catch(()=>{});schedule(retryMs);return;}
  task.bridgeId=job.id;
  try{
   const answer=String(await job.promise||'').trim();
   task.result=answer.slice(0,MAX_RESULT);
   task.verified=Array.isArray(job.evidence)&&job.evidence.length>0&&extractSources(job.evidence).length>0;
   task.evidenceCount=Array.isArray(job.evidence)?job.evidence.length:0;
   task.evidence=task.verified?job.evidence.slice(0,5):[];
   task.state=answer?(task.verified?'completed':'unverified'):'unverified';
   task.error=task.verified?null:'No verified read-tool evidence was received from Core.';
  }catch(error){
   if(task.cancelRequested){task.state='cancelled';task.error=null;}
   else if(error?.code==='CANCELLED'){task.state='queued';task.error='Paused so an interactive turn can run.';}
   else{task.state='failed';task.error=String(error?.message||error).slice(0,500);}
  }
  task.bridgeId=null;task.cancelRequested=false;task.updatedAt=clock();active=null;
  await persist(task).catch(()=>{task.state='failed';task.error='Could not persist task result.';});
  schedule(task.state==='queued'?retryMs:0);
 }
 async function submit(input){
  if(!started)await initialize();
  const text=String(input??'').trim();
  if(!text||text.length>MAX_INPUT||!authorize(text))throw Error('Only explicit, authorized read-only web tasks are accepted.');
  if(tasks.size>=MAX_TASKS)throw Error('Persistent task limit reached; remove an old task before creating another.');
  const now=clock();const task={id:crypto.randomUUID(),kind:'web_read',input:text,state:'queued',createdAt:now,updatedAt:now,attempts:0,result:null,error:null,verified:false,evidenceCount:0,evidence:[],bridgeId:null,cancelRequested:false};
  tasks.set(task.id,task);
  try{await persist(task);}catch(error){tasks.delete(task.id);throw error;}
  schedule();
  return safeTask(task);
 }
 async function cancel(id){
  if(!started)await initialize();
  const task=tasks.get(String(id));if(!task||['completed','unverified','failed','cancelled'].includes(task.state))return false;
  if(active===task&&task.bridgeId){task.cancelRequested=true;bridge.cancel(task.bridgeId);}
  else{task.state='cancelled';task.updatedAt=clock();await persist(task);}
  return true;
 }
 async function remove(id){
  if(!started)await initialize();
  const task=tasks.get(String(id));if(!task||task===active||['queued','running'].includes(task.state))return false;
  await writeQueue;
  await fs.rm(path.join(stateDir,task.id+'.json'),{force:false});
  tasks.delete(task.id);return true;
 }
 async function list(){if(!started)await initialize();return [...tasks.values()].sort((a,b)=>b.createdAt-a.createdAt).map(safeTask);}
 async function get(id){if(!started)await initialize();const task=tasks.get(String(id));return task?safeTask(task):null;}
 async function close(){stopped=true;clearTimeout(timer);timer=null;if(active?.bridgeId)bridge.cancel(active.bridgeId);await writeQueue;}
 return {initialize,submit,cancel,remove,list,get,close,pump};
}

module.exports={createPersistentTaskManager,MAX_TASKS,MAX_INPUT,MAX_RESULT};
