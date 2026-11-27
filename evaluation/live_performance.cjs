'use strict';
const os=require('node:os'),path=require('node:path'),{performance}=require('node:perf_hooks'),{spawnSync}=require('node:child_process');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
(async()=>{
 const config=createConfig(path.resolve(__dirname,'..')),adapter=createLocalModelAdapter(config),samples=[];
 for(let i=0;i<3;i++){
  const start=performance.now();let first=null;
  const text=await adapter.chatStream([{role:'user',content:'Hãy giải thích trong đúng một câu ngắn vì sao bầu trời có màu xanh.'}],{maxTokens:96,signal:AbortSignal.timeout(30000),onChunk:()=>{if(first===null)first=performance.now();}});
  if(!text.trim()||first===null)throw Error('Missing visible output');
  samples.push({first:Math.round(first-start),total:Math.round(performance.now()-start)});
 }
 console.log(`PERFORMANCE: model=${config.model} n=${samples.length} firstVisibleMedian=${median(samples.map(s=>s.first))}ms totalMedian=${median(samples.map(s=>s.total))}ms totalMax=${Math.max(...samples.map(s=>s.total))}ms`);
 console.log(`SYSTEM: RAM used=${Math.round((os.totalmem()-os.freemem())/1048576)}MiB total=${Math.round(os.totalmem()/1048576)}MiB logicalCPU=${os.cpus().length}`);
 const gpu=spawnSync('nvidia-smi',['--query-gpu=name,memory.used,memory.total,utilization.gpu','--format=csv,noheader,nounits'],{encoding:'utf8',timeout:3000,windowsHide:true});
 console.log('GPU SNAPSHOT: '+(gpu.status===0?gpu.stdout.trim().replace(/\r?\n/g,' | ')+' (name, MiB used, MiB total, utilization %)':'unavailable'));
 console.log('PASS model performance sample (not end-to-end voice or peak GPU)');
})().catch(e=>{console.error('FAIL live performance:',e.message);process.exitCode=1;});
