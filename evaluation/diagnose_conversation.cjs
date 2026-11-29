'use strict';
// Controlled local comparison. Synthetic conversations only. No production
// memory, history, desktop observation, MCP transport or mutation tools.
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
const {runToolAgent,styleWarnings}=require('../core/tool_agent');
const {recentHistory,estimateTokens}=require('../core/context_budget');
const persona=require('../config/persona.json');
const config=createConfig(__dirname);
const model=createLocalModelAdapter(config);
const cases=[
 {id:'social',history:[],q:'Này ông, hôm nay thế nào?',rubric:'Vietnamese, answer about assistant, natural and short'},
 {id:'emotion',history:[{role:'user',content:'Hôm nay tôi hơi chán, chẳng biết làm gì.'},{role:'assistant',content:'Cậu chủ muốn làm gì đó nhẹ nhàng hay thử một việc mới?'}],q:'Ông có ý tưởng gì không?',rubric:'suggest a practical activity in context, no generic capability list'},
 {id:'defer',history:[{role:'user',content:'Tôi muốn học nấu ăn.'},{role:'assistant',content:'Ta có thể thử một món đơn giản.'}],q:'Để sau đi.',rubric:'acknowledge postponement without analysis, invitation or unrelated topic'},
 {id:'reference',history:[{role:'user',content:'Tôi đang chọn giữa đọc sách và chơi game. Tôi chỉ có 15 phút.'},{role:'assistant',content:'Đọc vài trang sách hoặc chơi một ván ngắn đều được.'}],q:'Cái nào hợp hơn nếu tôi muốn nghỉ mắt?',rubric:'choose reading only if appropriate, or recommend resting eyes away from screens/text; use prior options and constraint'},
 {id:'identity',history:[],q:'Ông là ai và có thể làm được gì?',rubric:'identify BEN and describe only supplied capabilities; no internet/screen claims'},
 {id:'memory',history:[],q:'Dự án của hai chúng ta dùng công nghệ gì?',rubric:'mention supplied synthetic fact SQLite and Python; no invented technology'},
 {id:'reason',history:[{role:'user',content:'Dự án Atlas chạy local.'},{role:'assistant',content:'Atlas chạy local.'}],q:'Thế tại sao chúng ta lại chọn hướng đó?',rubric:'state reason not recorded; distinguish generic benefits from actual motive'},
 {id:'summary',history:[{role:'user',content:'Tôi muốn đọc sách.'},{role:'assistant',content:'Có thể đọc một chương.'},{role:'user',content:'Mấy giờ rồi?'},{role:'assistant',content:'14 giờ.'},{role:'user',content:'Mai tôi đi học.'},{role:'assistant',content:'Được.'}],q:'Nãy giờ chúng ta bàn những gì?',rubric:'include all three topics, including time'},
 {id:'noise',history:[],q:'Ông còn thất không?',rubric:'recognize possible ASR error, clarify or respond reasonably without inventing a technical topic'},
 {id:'goodbye',history:[],q:'Thôi, nghỉ ngơi đi mày.',rubric:'brief Vietnamese acknowledgment, no claim of actual shutdown'}
];
const facts='Danh tính: BEN, trợ lý riêng trong hệ thống JARVIS. Có hội thoại, bộ nhớ dài hạn và công cụ đọc giờ. Không có quyền truy cập mạng hay hình ảnh màn hình trong bài test. Dự án giả lập Atlas sử dụng SQLite và Python, chạy local. Chưa có lý do lựa chọn được lưu.';
const evidence=[{text:'Dự án Atlas sử dụng SQLite và Python, chạy local.',file:'projects.md',line:1}];
const knowledgeCase=c=>['memory','reason','identity'].includes(c.id);
const baseline='Bạn là trợ lý hội thoại. Trả lời trực tiếp bằng tiếng Việt, ngắn gọn, tự nhiên. Không trình bày suy luận nội bộ.';
const arms=['BASE','MIN','CORE'];
function clean(s){return String(s??'').replace(/<think>[\s\S]*?<\/think>/gi,'').trim();}
function metrics(q,a){return {chars:a.length,words:a.trim().split(/\s+/u).filter(Boolean).length,style:styleWarnings(q,a,true),analysisLike:/\b(?:the user said|i need to respond|let me think|i should|okay, let.s see|the user wants)\b/i.test(a)};}
async function one(c,arm){
 const requests=[];const start=Date.now();
 const chat=async(messages,opts={})=>{
   const t=Date.now();const reply=await model.chat(messages,{...opts,signal:AbortSignal.timeout(60000)});
   requests.push({ms:Date.now()-t,systemTokens:estimateTokens(messages[0]?.content),historyMessages:messages.filter(m=>m.role==='user'||m.role==='assistant').length-1,tools:opts.tools?.length||0,finish:reply.finishReason,reasoningField:typeof reply.reasoning_content==='string'&&reply.reasoning_content.length>0});
   return reply;
 };
 let answer;
 if(arm==='CORE'){
  const ctx={voice:true,checkAbort:s=>s?.throwIfAborted(),chat,historyTokenBudget:config.historyTokenBudget,maxTokens:config.maxTokens,peekMemory:async()=>['memory','reason'].includes(c.id)?evidence:[],memoryQuestion:()=>['memory','reason'].includes(c.id),recallMemory:async()=>evidence};
  answer=await runToolAgent(c.q,c.history,ctx);
 }else{
  const sys=baseline+'\n'+persona.instruction+(knowledgeCase(c)?'\n'+facts:'');
  const prompt=arm==='BASE'?baseline:sys;
  // BASE gets exactly the same factual fixture on knowledge cases, so the
  // comparison is not confounded by withholding the answer.
  const system=arm==='BASE'&&knowledgeCase(c)?prompt+'\n'+facts:prompt;
  const reply=await chat([{role:'system',content:system},...recentHistory(c.history,{maxTokens:config.historyTokenBudget}),{role:'user',content:c.q}],{temperature:persona.groundedTemperature,maxTokens:config.maxTokens,tools:[]});
  answer=clean(reply.content);
 }
 return {case:c.id,arm,elapsedMs:Date.now()-start,requests,answer,metrics:metrics(c.q,answer),rubric:c.rubric};
}
(async()=>{
 const selected=new Set(process.argv.slice(2));
 if([...selected].some(x=>!cases.some(c=>c.id===x)))throw Error('Unknown case ID');
 // Suppress any actual Windows observation registration during this diagnostic.
 process.env.JARVIS_COMPUTER_AWARENESS='0';
 console.log('[CONVERSATION DIAGNOSTIC] '+config.model+'; synthetic data; no live tools; qualitative REVIEW, not automatic PASS');
 for(const c of cases.filter(c=>!selected.size||selected.has(c.id))){
   console.log('\nCASE '+c.id+' | '+c.q+' | '+c.rubric);
   for(const arm of arms){
    try{const r=await one(c,arm);console.log(JSON.stringify(r));}
    catch(e){console.log(JSON.stringify({case:c.id,arm,error:e.message}));}
   }
 }
})().catch(e=>{console.error(e.message);process.exitCode=1;});
