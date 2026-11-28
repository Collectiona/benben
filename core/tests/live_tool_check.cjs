'use strict';
// Read-only live checks for both chat and voice HTTP routes.
const base='http://127.0.0.1:3876';
let passed=0,failed=0;
const timings={chat:[],voice:[]};
async function ask(message,voice=false){const started=Date.now();const r=await fetch(base+(voice?'/api/voice-stream':'/api/chat'),{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({message}),signal:AbortSignal.timeout(60000)});if(!r.ok)throw new Error('HTTP '+r.status+': '+await r.text());let answer;if(voice){const events=(await r.text()).split('\n').filter(s=>s.trim()).map(JSON.parse);const error=events.find(e=>e.type==='error');if(error)throw new Error(error.message);answer=events.find(e=>e.type==='done')?.answer;}else answer=(await r.json()).answer;if(typeof answer!=='string'||!answer.trim())throw new Error('Missing reply');const elapsed=Date.now()-started; timings[voice?'voice':'chat'].push(elapsed);console.log('  '+answer+' ['+elapsed+' ms]');return answer;}
async function check(name,fn){try{if(!(await fn()))throw new Error('Actual state did not match expected result');console.log('PASS '+name);passed++;}catch(e){console.error('FAIL '+name+': '+e.message);failed++;}}
(async()=>{
 const status=await (await fetch(base+'/api/status',{signal:AbortSignal.timeout(5000)})).json();if(!status.ready)throw Error('Core is not ready.');
 const version=await ask('/status');if(!version.includes('Unified Tool Agent'))throw Error('Wrong Core version. Restart JARVIS first.');
 timings.chat.length=0;
 for(const voice of [false,true]){
   await check((voice?'VOICE API':'CHAT API')+' obtains local time',async()=>/Thời gian hiện tại:/u.test(await ask('Hôm nay là ngày bao nhiêu?',voice)));
 }
 for(const [mode,values] of Object.entries(timings)){const sorted=[...values].sort((a,b)=>a-b);console.log('LATENCY '+mode+' (clock request): n='+sorted.length+' median='+sorted[Math.floor(sorted.length/2)]+'ms max='+sorted.at(-1)+'ms');}
 console.log('LIVE RESULT: '+passed+' PASS / '+failed+' FAIL');if(failed)process.exitCode=1;
})().catch(e=>{console.error('LIVE TEST ERROR:',e.message);process.exitCode=1;});
