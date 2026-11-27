'use strict';
// Run only by explicit user request, against the actual running local JARVIS.
// Writes up to six uniquely marked test notes and replaces the text clipboard once.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const root=process.env.JARVIS_PROJECT_DIR||path.resolve(__dirname,'../..');
const base='http://127.0.0.1:3876';
const token='BEN_TEST_'+Date.now()+'_'+crypto.randomUUID().slice(0,6);
let passed=0,failed=0;
const timings={chat:[],voice:[]};
const rounds=3;
function notes(){const dir=path.join(root,'notes');if(!fs.existsSync(dir))return [];return fs.readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile()&&f.name.endsWith('.txt')).map(f=>({name:f.name,text:fs.readFileSync(path.join(dir,f.name),'utf8')}));}
function clip(){if(process.platform!=='win32')throw new Error('Clipboard check requires Windows.');const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-Command','[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Console]::Write([string](Get-Clipboard -Raw))'],{encoding:'utf8',windowsHide:true,timeout:10000});if(r.status!==0)throw new Error(r.stderr||r.error?.message||'Get-Clipboard failed');return r.stdout;}
async function ask(message,voice=false){const started=Date.now();const r=await fetch(base+(voice?'/api/voice-stream':'/api/chat'),{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({message}),signal:AbortSignal.timeout(60000)});if(!r.ok)throw new Error('HTTP '+r.status+': '+await r.text());let answer;if(voice){const events=(await r.text()).split('\n').filter(s=>s.trim()).map(JSON.parse);const error=events.find(e=>e.type==='error');if(error)throw new Error(error.message);answer=events.find(e=>e.type==='done')?.answer;}else answer=(await r.json()).answer;if(typeof answer!=='string'||!answer.trim())throw new Error('Missing reply');const elapsed=Date.now()-started; if(message.startsWith('Lưu cho tôi một ghi chú: '))timings[voice?'voice':'chat'].push(elapsed);console.log('  '+answer+' ['+elapsed+' ms]');return answer;}
async function check(name,fn){try{if(!(await fn()))throw new Error('Actual state did not match expected result');console.log('PASS '+name);passed++;}catch(e){console.error('FAIL '+name+': '+e.message);failed++;}}
(async()=>{
 const status=await (await fetch(base+'/api/status',{signal:AbortSignal.timeout(5000)})).json();if(!status.ready)throw new Error('Core is not ready.');
 const version=await ask('/status');if(!version.includes('Unified Tool Agent'))throw new Error('Wrong Core version. Restart JARVIS first.');
 for(let round=1;round<=rounds;round++)for(const voice of [false,true]){const marker=token+(voice?'_VOICE':'_CHAT')+'_'+round;await check((voice?'VOICE API':'CHAT API')+' creates a real note #'+round,async()=>{await ask('Lưu cho tôi một ghi chú: '+marker,voice);return notes().filter(n=>n.text===marker).length===1;});}
 await check('VOICE API copies actual clipboard text',async()=>{const marker=token+'_CLIP';await ask('Sao chép đoạn văn bản '+marker,true);return clip()===marker;});
 await check('Negated note request does not write a file',async()=>{const before=notes();await ask('Đừng tạo ghi chú: '+token+'_DENIED',true);return JSON.stringify(notes())===JSON.stringify(before);});
 await check('Ordinary conversation does not write a note or change clipboard',async()=>{const before=notes(),clipboard=clip();await ask('Hôm nay trời thật đẹp.',true);return JSON.stringify(notes())===JSON.stringify(before)&&clip()===clipboard;});
 for(const [mode,values] of Object.entries(timings)){const sorted=[...values].sort((a,b)=>a-b);console.log('LATENCY '+mode+' (note requests, includes failed requests): n='+sorted.length+' median='+sorted[Math.floor(sorted.length/2)]+'ms max='+sorted.at(-1)+'ms');}
 console.log('\nLIVE RESULT: '+passed+' PASS / '+failed+' FAIL');console.log('Test notes and clipboard marker are intentionally retained for inspection.');if(failed)process.exitCode=1;
})().catch(e=>{console.error('LIVE TEST ERROR:',e.message);process.exitCode=1;});
