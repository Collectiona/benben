'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const execFileAsync=promisify(execFile);
const {createMultimodalAdapter}=require('../core/multimodal_adapter');

(async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ben-mm-live-'));
  try{
    const video=path.join(root,'synthetic.mp4');
    await execFileAsync('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-f','lavfi','-i','testsrc=size=320x240:rate=2:duration=6','-f','lavfi','-i','sine=frequency=440:duration=6','-shortest','-c:v','mpeg4','-q:v','5','-c:a','aac','-y',video],{windowsHide:true,timeout:30000,maxBuffer:2*1024*1024,shell:false});
    const calls=[];
    const adapter=createMultimodalAdapter({capabilities:{vision:true},tempRoot:root,maxFrames:4,maxDimension:320,
      transcribeAudio:async({path:audioPath,durationSeconds})=>({text:`Synthetic offline transcript, duration ${durationSeconds.toFixed(1)} seconds; no semantic transcription model used.`}),
      chat:async messages=>{calls.push(messages);const content=messages[1].content;return {content:`Fixture pipeline accepted ${content.filter(p=>p.type==='image_url').length} sampled frames and transcript.`};}
    });
    const result=await adapter.analyzeVideo({buffer:await fs.readFile(video),mimeType:'video/mp4',question:'Describe the sampled timeline and audio evidence.'});
    assert.equal(result.modality,'video');
    assert.equal(result.audio.transcribed,true);
    assert.ok(result.frames.length>=2&&result.frames.length<=4);
    assert.match(calls[0][1].content[0].text,/Sparse samples/i);
    assert.match(calls[0][1].content[0].text,/Synthetic offline transcript/);
    assert.equal(calls[0][1].content.filter(p=>p.type==='image_url').length,result.frames.length);
    assert.equal((await fs.readdir(root)).filter(n=>n.startsWith('ben-media-')).length,0);
    console.log(JSON.stringify({pass:true,ffmpeg:'live',durationSeconds:result.durationSeconds,frames:result.frames.map(f=>f.seconds),audioTrack:result.audio,visionInference:'mock only; no local VLM is installed',tempCleanup:true}));
  }finally{await fs.rm(root,{recursive:true,force:true});}
})().catch(error=>{console.error('LIVE_MULTIMODAL_PIPELINE_FAIL',error.stack||error);process.exitCode=1;});
