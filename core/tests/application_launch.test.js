'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createRegistry}=require('../tool_registry');
const app=require('../../plugins/application_launch');

function call(name,args,id='call-1'){return {id,function:{name,arguments:JSON.stringify(args)}};}

test('Windows app inventory rejects untrusted launch identifiers and caps enumeration',()=>{
 assert.deepEqual(app.decodeInventory('[{"Name":"Brave Browser","AppID":"Brave.App"},{"Name":"Unsafe","AppID":"x;Start-Process evil"}]'),[{name:'Brave Browser',appId:'Brave.App'}]);
 assert.throws(()=>app.decodeInventory(JSON.stringify(Array.from({length:201},(_,i)=>({Name:String(i),AppID:'App.'+i})))),/bound/);
 assert.ok(app.scoreName('brev','Brave Browser')>=0.55);
});

test('installed app launch requires a current appRef and exact action confirmation in Chat and Voice',async()=>{
 let launches=0,prepared=null;
 const rows=[{name:'Brave Browser',appId:'Brave.App'},{name:'Text Editor',appId:'Editor.App'}];
 const registry=createRegistry({wantsComputer:true,voice:true,listApplications:async()=>rows,launchApplication:async(id)=>{launches++;assert.equal(id,'Brave.App');},prepareAction:payload=>{prepared=payload;return 'exact preview';}});
 const find=registry.resolve(call('application_find',{query:'brev'}));
 const result=await find.execute(find.args);
 assert.equal(result.matches[0].name,'Brave Browser');
 const launch=registry.resolve(call('application_launch',{appRef:result.matches[0].appRef},'call-2'));
 assert.equal(await launch.execute(launch.args),'exact preview');
 assert.equal(launches,0,'preview must not start the app');
 assert.deepEqual(prepared.args,{application:'Brave Browser',operation:'launch'});
 await prepared.execute({});
 assert.equal(launches,1);
 await assert.rejects(launch.execute({appRef:'ffffffffffffffffffffffff'}),/reference/);
});

test('application launch capability is absent without an explicit computer request',()=>{
 const registry=createRegistry({wantsComputer:false});
 assert.equal(registry.tools.some(tool=>tool.function.name==='application_launch'),false);
});
