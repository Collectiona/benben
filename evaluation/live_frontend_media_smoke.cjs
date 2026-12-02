'use strict';

// Local-only production UI -> media API -> Bridge/Core -> LM Studio vision integration.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const zlib=require('node:zlib');
const {chromium}=require('playwright-core');

const WIDTH=320,HEIGHT=240;
const table=Uint32Array.from({length:256},(_,n)=>{let c=n;for(let i=0;i<8;i++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc32(buf){let c=0xffffffff;for(const b of buf)c=table[(c^b)&255]^(c>>>8);return(c^0xffffffff)>>>0;}
function chunk(name,data){const n=Buffer.from(name),body=Buffer.concat([n,data]),out=Buffer.alloc(data.length+12);out.writeUInt32BE(data.length,0);body.copy(out,4);out.writeUInt32BE(crc32(body),8+data.length);return out;}
function holdoutImage(){
 const pixels=Buffer.alloc(WIDTH*HEIGHT*3);for(let y=0;y<HEIGHT;y++)for(let x=0;x<WIDTH;x++){const i=(y*WIDTH+x)*3;pixels[i]=28;pixels[i+1]=60;pixels[i+2]=118;}
 const color=[15,205,194],cx=160,cy=120,r=48;
 for(let y=cy-r;y<=cy+r;y++)for(let x=cx-r;x<=cx+r;x++){const dx=(x-cx)/r,dy=(y-cy)/r;if(dy>=-0.85&&dy<=1&&Math.abs(dx)<=(dy+0.85)*0.55){const i=(y*WIDTH+x)*3;pixels[i]=color[0];pixels[i+1]=color[1];pixels[i+2]=color[2];}}
 const scan=Buffer.alloc((WIDTH*3+1)*HEIGHT);for(let y=0;y<HEIGHT;y++)pixels.copy(scan,y*(WIDTH*3+1)+1,y*WIDTH*3,(y+1)*WIDTH*3);
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(WIDTH,0);ihdr.writeUInt32BE(HEIGHT,4);ihdr[8]=8;ihdr[9]=2;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateSync(scan)),chunk('IEND',Buffer.alloc(0))]);
}

(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ben-media-ui-'));
 const file=path.join(dir,'holdout.png');fs.writeFileSync(file,holdoutImage(),{flag:'wx',mode:0o600});
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
  const context=await browser.newContext();
  await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:3876'?route.continue():route.abort());
  const page=await context.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const start=Date.now();const response=await page.goto('http://127.0.0.1:3876',{waitUntil:'domcontentloaded',timeout:15000});
  assert.equal(response.status(),200);await page.getByText('● JARVIS sẵn sàng',{exact:true}).waitFor({timeout:10000});
  await page.evaluate(()=>{window.__mediaChunks=[];new MutationObserver(()=>{const row=document.querySelectorAll('.bubble:not(.mine)');const value=row[row.length-1]?.lastElementChild?.textContent||'';if(value&&window.__mediaChunks.at(-1)!==value)window.__mediaChunks.push(value);}).observe(document.querySelector('#messages'),{subtree:true,childList:true,characterData:true});});
  const question='What shape and color are centered in this image? Answer in one concise sentence.';
  await page.locator('#input').fill(question);await page.locator('#media').setInputFiles(file);await page.locator('#send').click();
  await page.waitForFunction(()=>document.querySelector('#send')?.textContent==='Hủy',null,{timeout:10000});
  await page.waitForFunction(()=>document.querySelector('#send')?.textContent==='Gửi',null,{timeout:90000});
  const answer=(await page.locator('.bubble:not(.mine)').last().locator('div').last().textContent()).trim();
  const chunks=await page.evaluate(()=>window.__mediaChunks);
  assert.match(answer,/triangle|triangular/i,'Vision result did not identify the holdout shape: '+answer);
  assert.match(answer,/cyan|turquoise|teal/i,'Vision result did not identify the holdout color: '+answer);
  assert.doesNotMatch(answer,/<think>|tool_calls|"arguments"/i);
  assert.ok(chunks.length>=2,'Media analysis did not stream incremental visible output.');
  assert.equal(errors.length,0,errors.join('\n'));
  const inventory=await(await fetch('http://127.0.0.1:1234/api/v1/models',{signal:AbortSignal.timeout(5000)})).json();
  const qwen=inventory.models.find(item=>item.key==='qwen3-4b');
  const lfm=inventory.models.find(item=>item.key==='liquid/lfm3-vl-2b');
  assert.ok(qwen?.loaded_instances?.length,'Primary Qwen3-4B must remain loaded.');
  assert.equal(lfm?.loaded_instances?.length||0,0,'BEN should unload a vision instance it loaded for this request.');
  const status=await(await fetch('http://127.0.0.1:3876/api/status')).json();assert.equal(status.ready,true);assert.equal(status.busy,false);
  console.log(JSON.stringify({pass:true,route:'production Edge UI → /api/media-stream → Bridge/Core → LM Studio',answer,incrementalUpdates:chunks.length,imageBytes:fs.statSync(file).size,elapsedMs:Date.now()-start,modelsAfter:{qwenLoaded:true,visionLoaded:false},network:'loopback only'}));
  await context.close();
 }finally{await browser.close();await fs.promises.rm(dir,{recursive:true,force:true});}
})().catch(error=>{console.error('LIVE_FRONTEND_MEDIA_FAIL',error.stack||error);process.exitCode=1;});
