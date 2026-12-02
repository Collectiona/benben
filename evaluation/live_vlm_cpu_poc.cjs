'use strict';

// Local-only synthetic vision benchmark. Images are generated in memory and never saved.
const assert=require('node:assert/strict');
const os=require('node:os');
const zlib=require('node:zlib');
const {execFileSync}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
const {createMultimodalAdapter}=require('../core/multimodal_adapter');

const WIDTH=384,HEIGHT=256;
const crcTable=Uint32Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc32(buffer){let c=0xffffffff;for(const byte of buffer)c=crcTable[(c^byte)&0xff]^(c>>>8);return (c^0xffffffff)>>>0;}
function chunk(type,data){const name=Buffer.from(type),body=Buffer.concat([name,data]),out=Buffer.alloc(12+data.length);out.writeUInt32BE(data.length,0);body.copy(out,4);out.writeUInt32BE(crc32(body),8+data.length);return out;}
function png(pixels){const rows=Buffer.alloc((WIDTH*3+1)*HEIGHT);for(let y=0;y<HEIGHT;y++)pixels.copy(rows,y*(WIDTH*3+1)+1,y*WIDTH*3,(y+1)*WIDTH*3);const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(WIDTH,0);ihdr.writeUInt32BE(HEIGHT,4);ihdr[8]=8;ihdr[9]=2;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);}
function imageFor(inside,outer){
  const pixels=Buffer.alloc(WIDTH*HEIGHT*3,255);
  const set=(x,y,color)=>{if(x<0||y<0||x>=WIDTH||y>=HEIGHT)return;const i=(y*WIDTH+x)*3;pixels[i]=color[0];pixels[i+1]=color[1];pixels[i+2]=color[2];};
  const rect=(x,y,w,h,c)=>{for(let yy=y;yy<y+h;yy++)for(let xx=x;xx<x+w;xx++)set(xx,yy,c);};
  const circle=(cx,cy,r,c)=>{for(let y=cy-r;y<=cy+r;y++)for(let x=cx-r;x<=cx+r;x++)if((x-cx)**2+(y-cy)**2<=r*r)set(x,y,c);};
  const triangle=(cx,cy,r,c)=>{for(let y=cy-r;y<=cy+r;y++)for(let x=cx-r;x<=cx+r;x++){const a=(x-cx)/r,b=(y-cy)/r;if(b>=-0.8&&b<=1&&Math.abs(a)<=(b+0.8)*0.55)set(x,y,c);}};
  const draw=(obj,x,y)=>({square:()=>rect(x-20,y-20,40,40,obj.rgb),circle:()=>circle(x,y,21,obj.rgb),triangle:()=>triangle(x,y,24,obj.rgb)}[obj.shape]());
  const frame=[35,87,224];
  rect(116,54,6,148,frame);rect(116,54,152,6,frame);rect(262,54,6,148,frame);rect(116,196,152,6,frame);
  draw(inside,192,126);
  draw(outer[0],54,61);draw(outer[1],327,207);
  return png(pixels);
}
const samples=[
  {inside:{shape:'circle',color:'red',rgb:[220,35,45]},outer:[{shape:'square',color:'green',rgb:[20,160,75]},{shape:'triangle',color:'orange',rgb:[245,130,20]}]},
  {inside:{shape:'square',color:'yellow',rgb:[230,185,20]},outer:[{shape:'circle',color:'purple',rgb:[135,55,190]},{shape:'triangle',color:'cyan',rgb:[20,175,200]}]},
  {inside:{shape:'triangle',color:'magenta',rgb:[205,35,150]},outer:[{shape:'square',color:'brown',rgb:[135,80,35]},{shape:'circle',color:'navy',rgb:[35,55,145]}]}
];
function words(text){return String(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z]+/g,' ');}
async function main(){
  const base=createConfig(require('node:path').resolve(__dirname,'..'));
  const capabilities={...base.modelCapabilities,protocol:'openai-chat-completions',vision:true,toolCalling:false,streaming:false,contextWindowTokens:4096};
  const tokenBudget=Number(process.env.BEN_VLM_TOKEN_BUDGET)||768;
  const selectedSamples=samples.slice(0,Math.max(1,Number(process.env.BEN_VLM_SAMPLE_COUNT)||samples.length));
  const streaming=process.env.BEN_VLM_STREAMING==='1';
  const config={...base,model:process.env.BEN_VLM_MODEL_ID||'ben-lfm3-vl-poc',modelCapabilities:{...capabilities,streaming},maxTokens:tokenBudget};
  const model=createLocalModelAdapter(config);
  let activeCall=null;
  const chatStream=(messages,options={})=>model.chatStream(messages,{...options,onChunk:text=>{if(activeCall&&activeCall.firstVisibleMs===null)activeCall.firstVisibleMs=performance.now()-activeCall.started;options.onChunk?.(text);},onDiagnostic:value=>{if(activeCall)activeCall.diagnostic=value;}});
  const vision=createMultimodalAdapter({chat:model.chat,chatStream,capabilities,timeoutMs:90000,maxImageBytes:1024*1024});
  const originalFetch=globalThis.fetch,rawDiagnostics=[];
  globalThis.fetch=async(input,init)=>{
    const response=await originalFetch(input,init);
    try{
      if(!response.headers.get('content-type')?.includes('application/json'))return response;
      const body=await response.clone().json(),message=body?.choices?.[0]?.message||body?.message||{};
      rawDiagnostics.push({status:response.status,model:body.model||null,finishReason:body?.choices?.[0]?.finish_reason||body.finish_reason||null,messageKeys:Object.keys(message),contentType:Array.isArray(message.content)?'array':typeof message.content,contentChars:typeof message.content==='string'?message.content.length:Array.isArray(message.content)?message.content.reduce((n,p)=>n+(typeof p?.text==='string'?p.text.length:0),0):0,reasoningChars:[message.reasoning_content,message.reasoning,message.analysis].reduce((n,x)=>n+(typeof x==='string'?x.length:Array.isArray(x)?x.length:0),0),toolCalls:Array.isArray(message.tool_calls)?message.tool_calls.length:0,usage:body.usage||null});
    }catch{}
    return response;
  };
  const gpuSamples=[],cpuSamples=[],freeRamSamples=[];
  const sampleGpu=()=>{try{const row=execFileSync('nvidia-smi',['--query-gpu=memory.used,utilization.gpu','--format=csv,noheader,nounits'],{encoding:'utf8',timeout:1500}).trim().split(',');gpuSamples.push({vramMiB:Number(row[0]),gpuPercent:Number(row[1])});}catch{}};
  const cpuSnapshot=()=>os.cpus().reduce((a,c)=>({total:a.total+Object.values(c.times).reduce((x,y)=>x+y,0),idle:a.idle+c.times.idle}),{total:0,idle:0});
  let previousCpu=cpuSnapshot();
  const sampleSystem=()=>{const current=cpuSnapshot(),deltaTotal=current.total-previousCpu.total,deltaIdle=current.idle-previousCpu.idle;previousCpu=current;cpuSamples.push({sampledAtMs:Math.round(performance.now()-started),cpuPercent:deltaTotal>0?Math.round((1-deltaIdle/deltaTotal)*100):null});freeRamSamples.push(os.freemem());};
  sampleGpu();
  const sampler=setInterval(()=>{sampleGpu();sampleSystem();},1000);sampler.unref();
  const freeBefore=os.freemem(),rssBefore=process.memoryUsage().rss,started=performance.now(),runs=[];
  try{
    for(const sample of selectedSamples){
      const question='Look only at the diagram. Which shape and color are entirely inside the blue outlined frame? Give a concise answer.';
      const generationStarted=performance.now();
      const image=imageFor(sample.inside,sample.outer);
      const imageGenerationMs=Math.round(performance.now()-generationStarted);
      activeCall={started:performance.now(),firstVisibleMs:null,diagnostic:null};
      const begin=activeCall.started;
      const result=await vision.analyzeImage({buffer:image,mimeType:'image/png',question,onChunk:()=>{}});
      const text=words(result.text),ok=text.includes(sample.inside.shape)&&text.includes(sample.inside.color);
      runs.push({pass:ok,expected:`${sample.inside.color} ${sample.inside.shape}`,answer:result.text,imageBytes:image.length,imageGenerationMs,inferenceAndTransportMs:Math.round(performance.now()-begin),firstVisibleMs:activeCall.firstVisibleMs===null?null:Math.round(activeCall.firstVisibleMs),diagnostic:activeCall.diagnostic});
      activeCall=null;
      assert.equal(result.modality,'image');
    }
    assert.equal(runs.filter(x=>x.pass).length,selectedSamples.length,`Vision grounding score ${runs.filter(x=>x.pass).length}/${selectedSamples.length}`);
    sampleGpu();
    console.log(JSON.stringify({pass:true,model:config.model,tokenBudget,streaming,backend:'LM Studio local',imageCount:selectedSamples.length,runs,metrics:{elapsedMs:Math.round(performance.now()-started),modelCalls:runs.length,ramTotalMiB:Math.round(os.totalmem()/1048576),ramFreeBeforeMiB:Math.round(freeBefore/1048576),ramFreeAfterMiB:Math.round(os.freemem()/1048576),ramFreeMinMiB:freeRamSamples.length?Math.round(Math.min(...freeRamSamples)/1048576):null,processRssBeforeMiB:Math.round(rssBefore/1048576),processRssAfterMiB:Math.round(process.memoryUsage().rss/1048576),sampledMaxVramMiB:gpuSamples.length?Math.max(...gpuSamples.map(x=>x.vramMiB)):null,sampledMaxGpuPercent:gpuSamples.length?Math.max(...gpuSamples.map(x=>x.gpuPercent)):null,systemCpuMaxPercent:cpuSamples.length?Math.max(...cpuSamples.map(x=>x.cpuPercent||0)):null,gpuSampleCount:gpuSamples.length,systemCpuSamples:cpuSamples.length}}));
  }finally{clearInterval(sampler);globalThis.fetch=originalFetch;if(rawDiagnostics.length)console.log(JSON.stringify({rawDiagnostics}));}
}
main().catch(error=>{console.error('LIVE_VLM_POC_FAIL',error.stack||error);process.exitCode=1;});
