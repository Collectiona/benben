'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const observer=require('../../plugins/computer_awareness');

test('resource observations recognize natural Vietnamese and English requests without naming hardware',()=>{
 for(const phrase of ['Kiểm tra tài nguyên máy đang sử dụng','Máy tính còn bao nhiêu RAM và VRAM','Check current CPU and memory usage'])assert.equal(observer.matchSystemResources(phrase),true,phrase);
 assert.equal(observer.matchSystemResources('CPU là gì?'),false);
});

test('resource report uses measured CPU and memory and tolerates an unavailable GPU provider',async()=>{
 const snapshots=[[{times:{user:5,system:5,idle:90}}],[{times:{user:15,system:5,idle:100}}]];
 const result=await observer.readSystemResources({cpuSnapshot:()=>snapshots.shift(),memoryTotal:()=>1024*1024*1024,memoryFree:()=>256*1024*1024,sampleMs:0,run:async()=>{throw Error('nvidia-smi not installed');}});
 assert.deepEqual(result.cpu,{logicalCores:1,utilizationPercent:50});
 assert.deepEqual(result.memory,{totalMiB:1024,usedMiB:768,freeMiB:256,usedPercent:75});
 assert.equal(result.gpu,null);
 assert.match(observer.formatSystemResources(result),/RAM đang dùng 768\/1024 MiB/);
 assert.match(observer.formatSystemResources(result),/chưa đọc được số liệu GPU\/VRAM/);
});

test('system resource tool is registered as read-only observation',()=>{
 const {createRegistry}=require('../tool_registry');
 const registry=createRegistry({voice:true});
 const hit=registry.matchObservation('Kiểm tra tài nguyên máy đang sử dụng');
 assert.equal(hit?.name,'system_resources');
 assert.equal(hit?.readOnly,undefined);
});

test('resource sampling cooperatively cancels before reading or invoking GPU tooling',async()=>{
 const controller=new AbortController();let gpuCalls=0;
 const pending=observer.readSystemResources({signal:controller.signal,sampleMs:1000,run:async()=>{gpuCalls++;return {stdout:''};}});
 controller.abort(Object.assign(new Error('cancelled'),{name:'AbortError'}));
 await assert.rejects(pending,{name:'AbortError'});
 assert.equal(gpuCalls,0);
});
