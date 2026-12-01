'use strict';
const os=require('node:os'),path=require('node:path'),{performance}=require('node:perf_hooks'),{spawnSync}=require('node:child_process');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
(async()=>{
 const config=createConfig(path.resolve(__dirname,'..')),adapter=createLocalModelAdapter(config),samples=[];
 for(let i=0;i<3;i++){
  const start=performance.now();let first=null;
  let diagnostic=null;
  const text=await adapter.chatStream([{role:'user',content:'In one short sentence, explain why the sky appears blue.'}],{maxTokens:config.maxTokens,signal:AbortSignal.timeout(60000),onChunk:()=>{if(first===null)first=performance.now();},onDiagnostic:value=>{diagnostic=value;}});
  if(!text.trim()||first===null)throw Error('Missing visible output');
  if(diagnostic?.fallback)throw Error('Native stream did not produce visible content within the configured token budget');
  samples.push({first:Math.round(first-start),total:Math.round(performance.now()-start),finish:diagnostic?.finishReason,reasoningChars:diagnostic?.reasoningChars||0,contentChars:diagnostic?.contentChars||text.length});
 }
 console.log(`PERFORMANCE: model=${config.model} n=${samples.length} firstVisibleMedian=${median(samples.map(s=>s.first))}ms totalMedian=${median(samples.map(s=>s.total))}ms totalMax=${Math.max(...samples.map(s=>s.total))}ms`);
 console.log(`STREAM: finish=${samples.map(s=>s.finish).join(',')} reasoningCharsMedian=${median(samples.map(s=>s.reasoningChars))} contentCharsMedian=${median(samples.map(s=>s.contentChars))} fallback=0`);
 console.log(`SYSTEM: RAM used=${Math.round((os.totalmem()-os.freemem())/1048576)}MiB total=${Math.round(os.totalmem()/1048576)}MiB logicalCPU=${os.cpus().length}`);
 const gpu=spawnSync('nvidia-smi',['--query-gpu=name,memory.used,memory.total,utilization.gpu','--format=csv,noheader,nounits'],{encoding:'utf8',timeout:3000,windowsHide:true});
 console.log('GPU SNAPSHOT: '+(gpu.status===0?gpu.stdout.trim().replace(/\r?\n/g,' | ')+' (name, MiB used, MiB total, utilization %)':'unavailable'));
 console.log('PASS model performance sample (not end-to-end voice or peak GPU)');
})().catch(e=>{console.error('FAIL live performance:',e.message);process.exitCode=1;});
