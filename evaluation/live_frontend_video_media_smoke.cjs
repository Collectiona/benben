'use strict';

// Offline synthetic audio/video holdout through the production upload UI and Core.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright-core');

function run(file,args,options={}){return execFileSync(file,args,{encoding:'utf8',timeout:options.timeout||90000,maxBuffer:4*1024*1024,windowsHide:true,...options});}
function norm(text){return String(text).toLocaleLowerCase('en-US').replace(/[^a-z0-9]+/g,' ').trim();}
function resourceSample(){let gpu=null;try{const row=execFileSync('nvidia-smi',['--query-gpu=memory.used,utilization.gpu','--format=csv,noheader,nounits'],{encoding:'utf8',timeout:1500}).trim().split(',');gpu={vramMiB:Number(row[0]),gpuPercent:Number(row[1])};}catch{}return {freeRamMiB:Math.round(os.freemem()/1048576),gpu};}

(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ben-video-ui-'));
 const wav=path.join(dir,'synthetic-speech.wav'),video=path.join(dir,'synthetic-video.mp4');
 const python=path.resolve(__dirname,'..','.venv','Scripts','python.exe');
 const speechCode="import pyttsx3,sys; e=pyttsx3.init('sapi5'); e.setProperty('rate',150); e.save_to_file('The red marker turns green at the scene change.',sys.argv[1]); e.runAndWait(); e.stop()";
 const prepStart=Date.now();
 try{
  run(python,['-c',speechCode,wav],{timeout:30000});
  const filter='[0:v]drawbox=x=80:y=60:w=160:h=120:color=red:t=fill[a];[1:v]drawbox=x=80:y=60:w=160:h=120:color=green:t=fill[b];[a][b]concat=n=2:v=1:a=0,format=yuv420p[v];[2:a]adelay=1000,apad=whole_dur=8[aud]';
  run('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-y','-f','lavfi','-i','color=c=blue:s=320x240:r=5:d=4','-f','lavfi','-i','color=c=yellow:s=320x240:r=5:d=4','-i',wav,'-filter_complex',filter,'-map','[v]','-map','[aud]','-t','8','-c:v','libx264','-preset','ultrafast','-crf','35','-c:a','aac',video],{timeout:30000});
  assert.ok(fs.statSync(video).size<32*1024*1024);
  const browser=await chromium.launch({channel:'msedge',headless:true});
  let sampler;
  try{
   const context=await browser.newContext();
   await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:3876'?route.continue():route.abort());
   const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
   const start=Date.now(),samples=[resourceSample()];sampler=setInterval(()=>samples.push(resourceSample()),1000);sampler.unref();const response=await page.goto('http://127.0.0.1:3876',{waitUntil:'domcontentloaded',timeout:15000});
   assert.equal(response.status(),200);await page.getByText('● JARVIS sẵn sàng',{exact:true}).waitFor({timeout:10000});
   await page.evaluate(()=>{window.__updates=[];new MutationObserver(()=>{const row=document.querySelectorAll('.bubble:not(.mine)'),value=row[row.length-1]?.lastElementChild?.textContent||'';if(value&&window.__updates.at(-1)!==value)window.__updates.push(value);}).observe(document.querySelector('#messages'),{subtree:true,childList:true,characterData:true});});
   const question='Briefly report the two scenes in order with timestamps, quote the spoken sentence, and state the approximate change time. Use at most three concise bullets.';
   await page.locator('#input').fill(question);await page.locator('#media').setInputFiles(video);await page.locator('#send').click();
   await page.waitForFunction(()=>document.querySelector('#send')?.textContent==='Hủy',null,{timeout:10000});
   await page.waitForFunction(()=>document.querySelector('#send')?.textContent==='Gửi',null,{timeout:150000});
   const answer=(await page.locator('.bubble:not(.mine)').last().locator('div').last().textContent()).trim(),updates=await page.evaluate(()=>window.__updates);
   const normalized=norm(answer);
   for(const term of ['red','green','blue','yellow','red marker turns green at the scene change'])assert.ok(normalized.includes(norm(term)),`Video response omitted '${term}': ${answer}`);
   const transitionLine=answer.split(/\r?\n/).find(line=>/transition|scene change|change time|time of change|change occurs|changes to/i.test(line))||'';
   const transitionCue=transitionLine.search(/transition|scene change|change occurs|changes to/i);
   const transitionTail=transitionCue<0?'':transitionLine.slice(transitionCue);
   const between=transitionTail.match(/\bbetween\b[^.!?\n]*/i)?.[0]||'';
   const betweenTimes=[...between.matchAll(/(\d+(?:\.\d+)?)\s*(?:s|sec(?:ond)?s?)\b/gi)].map(match=>Number(match[1]));
   const transitionRangeSupported=betweenTimes.length>=2&&betweenTimes.at(-1)-betweenTimes[0]<=0.75&&betweenTimes[0]<=4.25&&betweenTimes.at(-1)>=3.75;
   const transitionPoint=transitionTail.match(/(?:at|around|about|approximately|~)\s*(\d+(?:\.\d+)?)\s*(?:s|sec(?:ond)?s?)\b/i);
   const transitionPointSupported=!!transitionPoint&&Math.abs(Number(transitionPoint[1])-4)<=0.5;
   const transitionSupported=between?transitionRangeSupported:transitionPointSupported;
   const speechLine=answer.split(/\r?\n/).find(line=>norm(line).includes(norm('The red marker turns green at the scene change')))||'';
   const parseRange=line=>line.match(/(\d+(?:\.\d+)?)\s*[\u2012-\u2015-]\s*(?:~|≈)?(\d+(?:\.\d+)?)\s*(?:s|sec(?:ond)?s?)\b/i);
   const speechRange=parseRange(speechLine);
   const categoricalSilence=answer.split(/\r?\n/).some(line=>/\b(?:no speech|no spoken words|silence|silent)\b/i.test(line));
   const noTranscriptWords=answer.split(/\r?\n/).filter(line=>/no words transcribed/i.test(line));
   const transcriptConsistent=!categoricalSilence&&noTranscriptWords.every(line=>{
    const range=parseRange(line);
    if(!range||!speechRange)return false;
    return Number(range[1])<Number(speechRange[2])&&Number(range[2])>Number(speechRange[1])?false:true;
   });
   assert.ok(transcriptConsistent,'An audio absence claim overlaps or cannot be compared with the transcript interval: '+answer);
   assert.ok(transitionSupported,'Transition timestamp does not support the known 4 s transition: '+answer);
   assert.doesNotMatch(answer,/<think>|tool_calls|"arguments"/i);assert.ok(updates.length>=2);assert.equal(errors.length,0,errors.join('\n'));
   const inventory=await(await fetch('http://127.0.0.1:1234/api/v1/models')).json();
   const qwen=inventory.models.find(item=>item.key==='qwen3-4b'),lfm=inventory.models.find(item=>item.key==='liquid/lfm3-vl-2b');
   assert.ok(qwen?.loaded_instances?.length);assert.equal(lfm?.loaded_instances?.length||0,0);
   const status=await(await fetch('http://127.0.0.1:3876/api/status')).json();assert.equal(status.ready,true);assert.equal(status.busy,false);
   clearInterval(sampler);samples.push(resourceSample());
   const gpu=samples.flatMap(sample=>sample.gpu?[sample.gpu]:[]);
   console.log(JSON.stringify({pass:true,route:'Edge production UI → bounded media upload → Core/Bridge → offline Whisper → local LFM3-VL',answer,streamUpdates:updates.length,videoBytes:fs.statSync(video).size,preparationMs:Date.now()-prepStart,analysisAndUiMs:Date.now()-start,resources:{freeRamBeforeMiB:samples[0]?.freeRamMiB,freeRamMinimumMiB:Math.min(...samples.map(sample=>sample.freeRamMiB)),peakVramMiB:gpu.length?Math.max(...gpu.map(sample=>sample.vramMiB)):null,peakGpuPercent:gpu.length?Math.max(...gpu.map(sample=>sample.gpuPercent)):null,samples:samples.length},modelsAfter:{qwenLoaded:true,visionLoaded:false},network:'loopback only'}));
   await context.close();
  }finally{clearInterval(sampler);await browser.close();}
 }finally{await fs.promises.rm(dir,{recursive:true,force:true});}
})().catch(error=>{console.error('LIVE_FRONTEND_VIDEO_FAIL',error.stack||error);process.exitCode=1;});
