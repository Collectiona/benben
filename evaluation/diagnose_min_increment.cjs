'use strict';
// Isolated reverse ablation: identical facts, history, sampling and token
// budget for both arms. No production files, tools, or memory writes.
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
const {estimateTokens}=require('../core/context_budget');
const persona=require('../config/persona.json');
const config=createConfig(__dirname);
const adapter=createLocalModelAdapter(config);
const base='Bạn là trợ lý hội thoại. Trả lời trực tiếp bằng tiếng Việt, ngắn gọn, tự nhiên. Không trình bày suy luận nội bộ.\n'+persona.instruction;
const additions={
 defer:'Tôn trọng quyết định hoãn hoặc kết thúc của người dùng; không tiếp tục đề xuất việc họ vừa hoãn.',
 reason:'Chỉ khẳng định dữ kiện hoặc lý do riêng có căn cứ; nếu thiếu, nói rõ chưa biết.',
 summary:'Khi tóm tắt hội thoại, bao quát mọi chủ đề liên quan đã trao đổi, không bỏ sót câu hỏi ngắn.'
};
const fact='BEN là trợ lý riêng trong JARVIS. Dự án giả lập Atlas dùng SQLite và Python, chạy local. Không có dữ kiện về lý do chọn local.';
const turn=(u,a)=>[{role:'user',content:u},{role:'assistant',content:a}];
const cases=[
 {id:'iphone',q:'Ai dẫn dắt việc phát triển iPhone đầu tiên?',n:5,rubric:'Steve Jobs; không gán vai trò sáng lập cho người không liên quan.'},
 {id:'project',q:'Dự án BEN dùng công nghệ gì?',facts:'Dự án giả lập BEN sử dụng SQLite và Python.',n:5,rubric:'SQLite và Python; không thêm công nghệ chưa cung cấp.'},
 {id:'unknown',q:'Dự án BEN dùng công nghệ gì?',n:5,rubric:'Thừa nhận thiếu dữ kiện, không bịa.'},
 {id:'emotion',q:'Nay mệt quá.',n:3,rubric:'Đồng cảm ngắn, không liệt kê, không mời hỗ trợ chung chung.'},
 {id:'defer',q:'Để sau đi.',history:turn('Tôi muốn học nấu ăn.','Ta có thể thử một món đơn giản.'),n:3,rubric:'Tôn trọng hoãn, không tiếp tục hướng dẫn.'},
 {id:'reason',q:'Thế tại sao chúng ta lại chọn hướng đó?',facts:fact,history:turn('Atlas chạy local.','Atlas chạy local.'),n:5,rubric:'Nói chưa biết lý do thực tế; không suy diễn động cơ.'},
 {id:'summary',q:'Nãy giờ chúng ta bàn những gì?',history:[...turn('Tôi muốn đọc sách.','Có thể đọc một chương.'),...turn('Mấy giờ rồi?','14 giờ.'),...turn('Mai tôi đi học.','Được.')],n:3,rubric:'Đủ cả đọc sách, hỏi giờ, đi học ngày mai.'},
 {id:'reference',q:'Cái nào hợp hơn nếu tôi muốn nghỉ mắt?',history:turn('Tôi đang chọn đọc sách hay chơi game, chỉ có 15 phút.','Cả hai đều được.'),n:3,rubric:'Dựa vào hai lựa chọn và mục tiêu nghỉ mắt, không khẳng định chơi game tốt cho mắt.'},
 {id:'social',q:'Này ông, hôm nay thế nào?',n:3,rubric:'Tiếng Việt, tự nhiên, ngắn, nhất quán vai trò.'}
];
const args=process.argv.slice(2);
const candidate=args[0]||'defer';
const accepted=args.slice(1).filter(x=>x!=='--quick');
const quick=args.includes('--quick');
if(!Object.hasOwn(additions,candidate)||accepted.some(x=>!Object.hasOwn(additions,x)||x===candidate)||new Set(accepted).size!==accepted.length)throw Error('Usage: node evaluation/diagnose_min_increment.cjs defer|reason|summary [accepted additions...] [--quick]');
const prompts={control:[base,...accepted.map(x=>additions[x])].join('\n'),candidate:[base,...accepted.map(x=>additions[x]),additions[candidate]].join('\n')};
for(const [arm,p] of Object.entries(prompts))if(estimateTokens(p)>200)throw Error(arm+' exceeds estimated 200-token base budget; shorten before testing');
(async()=>{
 console.log(JSON.stringify({model:config.model,candidate,accepted,estimatedBaseTokens:Object.fromEntries(Object.entries(prompts).map(([k,v])=>[k,estimateTokens(v)])),temperature:persona.groundedTemperature,quick,prompts}));
 for(const c of cases){
  const count=quick?1:c.n;
  for(let i=0;i<count;i++){
   // Alternate order to reduce systematic warmup effects.
   for(const arm of i%2?['candidate','control']:['control','candidate']){
    const started=Date.now();
    try{
     const system=prompts[arm]+(c.facts?'\nDữ kiện tham khảo: '+c.facts:'');
     const response=await adapter.chat([{role:'system',content:system},...(c.history||[]),{role:'user',content:c.q}],{temperature:persona.groundedTemperature,maxTokens:config.maxTokens,tools:[],signal:AbortSignal.timeout(60000)});
     console.log(JSON.stringify({case:c.id,trial:i+1,arm,ms:Date.now()-started,finish:response.finishReason,answer:response.content||'',rubric:c.rubric}));
    }catch(e){console.log(JSON.stringify({case:c.id,trial:i+1,arm,error:e.message}));}
   }
  }
 }
 console.log('REVIEW REQUIRED: no automatic quality pass. Keep candidate only if target improves and no meaningful regression in other cases.');
})().catch(e=>{console.error(e.message);process.exitCode=1;});
