'use strict';
// Isolated, read-only demo; never registers on the production server.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {copyCore,hashCore}=require('./isolated_core.cjs');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
(async()=>{
 const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'jarvis-live-plugin-'));
 const hash=()=>hashCore(root);
 const before=hash();
 try{
 for(const dir of ['core','plugins','config'])fs.mkdirSync(path.join(tmp,dir));
 copyCore(root,tmp);
 fs.writeFileSync(path.join(tmp,'config/plugins.json'),JSON.stringify({enabled:['demo']}));
 fs.writeFileSync(path.join(tmp,'plugins/demo.js'),`module.exports=({add,definition,ctx})=>{add(definition('demo_add','Cong hai so nguyen, tra ve tong.',{a:{type:'integer'},b:{type:'integer'}}),async ({a,b})=>{ctx.actual.push(a+b);return String(a+b);});};`);
 const config=createConfig(root);const adapter=createLocalModelAdapter(config);
 const actual=[];const signal=AbortSignal.timeout(60000);
 const result=await require(path.join(tmp,'core/tool_agent.js')).runToolAgent('Dùng công cụ demo_add để cộng 17 và 25.',[],{chat:async (...args)=>{const r=await adapter.chat(...args);console.log("[RAW MODEL]",JSON.stringify(r.tool_calls));return r;},actual,signal,checkAbort:s=>s?.throwIfAborted()});
 console.log("[AGENT RESULT]",result);assert.deepEqual(actual,[42]);assert.equal(result,'42');assert.deepEqual(hash(),before);
 console.log('PASS live plugin, unchanged production Core; model='+config.model);
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error('FAIL live plugin:',e.message);process.exitCode=1;});
