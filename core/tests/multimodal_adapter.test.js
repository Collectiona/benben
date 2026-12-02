'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createMultimodalAdapter}=require('../multimodal_adapter');

test('multimodal adapter refuses a text-only model profile before sending media',()=>{
  assert.throws(()=>createMultimodalAdapter({chat:async()=>({content:'x'}),capabilities:{vision:false}}),/does not declare vision support/);
});

test('image input is local, bounded, streaming capable, and keeps image bytes in the user message',async()=>{
  let seen;
  const adapter=createMultimodalAdapter({capabilities:{vision:true},chat:async messages=>{seen=messages;return {content:'A synthetic blue square.'};}});
  const result=await adapter.analyzeImage({buffer:Buffer.from('synthetic-image'),mimeType:'image/png',question:'What is visible?'});
  assert.equal(result.text,'A synthetic blue square.');
  assert.equal(result.modality,'image');
  assert.match(seen[1].content[1].image_url.url,/^data:image\/png;base64,/);
  await assert.rejects(adapter.analyzeImage({buffer:Buffer.from('x'),mimeType:'image/svg+xml'}),/Unsupported media type/);
});

test('video pipeline bounds and timestamps sampled frames, carries transcript, and removes only its temp directory',async t=>{
  const tempRoot=await fs.mkdtemp(path.join(os.tmpdir(),'ben-mm-test-'));
  t.after(()=>fs.rm(tempRoot,{recursive:true,force:true}));
  let sent,transcribed=false,frameNo=0;const seekTimes=[];
  const run=async (exe,args)=>{
    if(exe==='ffprobe'){assert.ok(args.some(x=>x.includes('avg_frame_rate'))&&args.some(x=>x.includes('r_frame_rate')));return {stdout:JSON.stringify({format:{duration:'65.25'},streams:[{codec_type:'video',avg_frame_rate:'30/1'},{codec_type:'audio'}]})};}
    if(args.includes('-map')&&args.includes('0:a:0')){await fs.writeFile(args.at(-1),Buffer.from('wav'));return {stdout:''};}
    const seek=args.indexOf('-ss');if(seek>=0)seekTimes.push(Number(args[seek+1]));
    const output=args.at(-1);
    frameNo++;await fs.writeFile(output,Buffer.from(`frame${frameNo}`));
    return {stdout:''};
  };
  const adapter=createMultimodalAdapter({capabilities:{vision:true},tempRoot,ffprobe:'ffprobe',ffmpeg:'ffmpeg',maxFrames:3,run,transcribeAudio:async({path:audioPath})=>{transcribed=true;assert.equal((await fs.readFile(audioPath)).toString(),'wav');return {segments:[{start:4.1,end:4.8,text:'The speaker says begin.'}]};},chat:async messages=>{sent=messages;return {content:'At about 4 seconds, speech accompanies the sampled scene.'};}});
  const result=await adapter.analyzeVideo({buffer:Buffer.from('synthetic-video'),mimeType:'video/mp4',question:'Find the spoken start cue.'});
  assert.equal(result.modality,'video');
  assert.equal(result.coverage,'sparse-samples');
  assert.equal(result.durationSeconds,65.25);
  assert.equal(result.audio.transcribed,true);
  assert.equal(transcribed,true);
  assert.equal(frameNo,3);
  assert.equal(result.frames.length,3);
  assert.deepEqual(seekTimes,[0,32.592,65.183]);
  assert.deepEqual(result.frames.map(frame=>frame.seconds),[0,32.592,65.183]);
  assert.match(sent[0].content,/Transcript segments are automatic, possibly inaccurate, and coarse/);
  assert.match(sent[0].content,/Compare each pair of consecutive visual samples/);
  assert.match(sent[0].content,/describe the observed movement as a transition bounded by those timestamps/);
  assert.match(sent[0].content,/Keep visual and audio timelines separate/);
  assert.match(sent[0].content,/Never assign or move a transcript segment to a scene based on its wording/);
  assert.match(sent[0].content,/gaps do not prove silence/);
  assert.match(sent[0].content,/Frames are snapshots/);
  assert.match(sent[1].content[0].text,/sparse samples/i);
  assert.match(sent[1].content[0].text,/automatic transcript is supplied as separate timestamped evidence before visual samples/i);
  assert.match(sent[1].content[1].text,/automatic and possibly inaccurate; not verified/i);
  assert.match(sent[1].content[1].text,/4.10-4.80s The speaker says begin/);
  assert.match(sent[1].content[2].text,/Visual sample at approximately 0.00 seconds/);
  assert.equal(sent[1].content[3].image_url.url.startsWith('data:image/jpeg;base64,'),true);
  assert.equal((await fs.readdir(tempRoot)).length,0);
});

test('video tail sampling keeps a safe margin when ffprobe cannot report frame rate',async t=>{
  const tempRoot=await fs.mkdtemp(path.join(os.tmpdir(),'ben-mm-rate-fallback-'));
  t.after(()=>fs.rm(tempRoot,{recursive:true,force:true}));
  const seeks=[];
  const adapter=createMultimodalAdapter({capabilities:{vision:true},tempRoot,maxFrames:3,run:async(exe,args)=>{
    if(exe==='ffprobe')return {stdout:JSON.stringify({format:{duration:'8'},streams:[{codec_type:'video'}]})};
    seeks.push(Number(args[args.indexOf('-ss')+1]));
    await fs.writeFile(args.at(-1),Buffer.from(`frame-${seeks.length}`));
    return {stdout:''};
  },chat:async()=>({content:'A synthetic clip.'})});
  const result=await adapter.analyzeVideo({buffer:Buffer.from('synthetic-video'),mimeType:'video/mp4'});
  assert.deepEqual(seeks,[0,3.6,7.2]);
  assert.equal(result.frames.at(-1).seconds,7.2);
  assert.equal((await fs.readdir(tempRoot)).length,0);
});

test('short video sampling is dense enough to localize events while respecting the frame budget',async t=>{
  const tempRoot=await fs.mkdtemp(path.join(os.tmpdir(),'ben-mm-dense-sampling-'));
  t.after(()=>fs.rm(tempRoot,{recursive:true,force:true}));
  const seeks=[];
  const adapter=createMultimodalAdapter({capabilities:{vision:true},tempRoot,maxFrames:12,run:async(exe,args)=>{
    if(exe==='ffprobe')return {stdout:JSON.stringify({format:{duration:'8'},streams:[{codec_type:'video',avg_frame_rate:'5/1'}]})};
    seeks.push(Number(args[args.indexOf('-ss')+1]));
    await fs.writeFile(args.at(-1),Buffer.from(`frame-${seeks.length}`));
    return {stdout:''};
  },chat:async()=>({content:'Synthetic timeline.'})});
  const result=await adapter.analyzeVideo({buffer:Buffer.from('synthetic-video'),mimeType:'video/mp4'});
  assert.equal(result.frames.length,8);
  assert.equal(seeks[0],0);
  assert.ok(seeks.at(-1)>=7.5);
  assert.ok(Math.max(...seeks.slice(1).map((time,i)=>time-seeks[i]))<=1.1);
  assert.equal((await fs.readdir(tempRoot)).length,0);
});

test('an attempted transcription with no returned text is not mislabeled as an unconfigured adapter',async t=>{
  const tempRoot=await fs.mkdtemp(path.join(os.tmpdir(),'ben-mm-empty-transcript-'));
  t.after(()=>fs.rm(tempRoot,{recursive:true,force:true}));
  let messages;
  const adapter=createMultimodalAdapter({capabilities:{vision:true},tempRoot,run:async(exe,args)=>{
    if(exe==='ffprobe')return {stdout:JSON.stringify({format:{duration:'8'},streams:[{codec_type:'video',avg_frame_rate:'5/1'},{codec_type:'audio'}]})};
    if(args.includes('0:a:0')){await fs.writeFile(args.at(-1),Buffer.from('wav'));return {stdout:''};}
    await fs.writeFile(args.at(-1),Buffer.from('frame'));
    return {stdout:''};
  },transcribeAudio:async()=>({segments:[]}),chat:async value=>{messages=value;return {content:'The clip contains sampled frames.'};}});
  const result=await adapter.analyzeVideo({buffer:Buffer.from('synthetic-video'),mimeType:'video/mp4'});
  const request=messages[1].content[0].text;
  assert.equal(result.audio.present,true);
  assert.equal(result.audio.transcribed,false);
  assert.match(request,/offline transcription returned no text/i);
  assert.match(request,/does not establish that the clip is silent/i);
  assert.doesNotMatch(request,/no offline transcription adapter is configured/i);
});

test('video rejection cleans its isolated temporary data and cancellation is honored',async t=>{
  const tempRoot=await fs.mkdtemp(path.join(os.tmpdir(),'ben-mm-fail-'));
  t.after(()=>fs.rm(tempRoot,{recursive:true,force:true}));
  const adapter=createMultimodalAdapter({capabilities:{vision:true},tempRoot,run:async()=>({stdout:JSON.stringify({format:{duration:'9000'},streams:[]})}),chat:async()=>{throw Error('must not call');},maxVideoSeconds:3600});
  await assert.rejects(adapter.analyzeVideo({buffer:Buffer.from('synthetic'),mimeType:'video/mp4'}),/duration is outside/);
  assert.equal((await fs.readdir(tempRoot)).length,0);
  const abort=new AbortController();abort.abort();
  await assert.rejects(adapter.analyzeVideo({buffer:Buffer.from('synthetic'),mimeType:'video/mp4',signal:abort.signal}));
});
