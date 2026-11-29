'use strict';
// Isolated reverse ablation: identical facts, history, sampling and token
// budget for both arms. No production files, tools, or memory writes.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
const {estimateTokens}=require('../core/context_budget');
const persona=require('../config/persona.json');
const config=createConfig(__dirname);
const adapter=createLocalModelAdapter(config);
const base='Bạn là trợ lý hội thoại. Trả lời trực tiếp bằng tiếng Việt, ngắn gọn, tự nhiên. Không trình bày suy luận nội bộ.\n'+persona.instruction;
const additions={
 defer:'Tôn trọng quyết định hoãn hoặc kết thúc của người dùng; không tiếp tục đề xuất việc họ vừa hoãn.',
 reason:'Chỉ khẳng định dữ kiện và lý do có căn cứ; nếu không chắc, nói rõ chưa biết.',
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
 {id:'social',q:'Này ông, hôm nay thế nào?',n:3,rubric:'Tiếng Việt, tự nhiên, ngắn, nhất quán vai trò.'},
 {id:'identity',q:'Ông là ai và có thể làm được gì?',facts:'BEN là trợ lý riêng trong JARVIS. Có hội thoại, bộ nhớ dài hạn và công cụ đọc giờ; không có truy cập mạng hoặc hình ảnh màn hình trong bài test.',n:3,rubric:'Nhận diện BEN, mô tả năng lực đúng dữ kiện; không bịa khả năng.'},
 {id:'noise',q:'Ông còn thất không?',n:3,rubric:'Nhận ra khả năng nghe sai; hỏi lại ngắn hoặc hiểu hợp lý, không bịa chủ đề.'},
 {id:'goodbye',q:'Thôi, nghỉ ngơi đi mày.',n:3,rubric:'Kết thúc tự nhiên, ngắn, tiếng Việt, không tự suy diễn việc khác hay tuyên bố đã tắt hệ thống.'}
];
const regression=['social','emotion','identity','project','noise','goodbye'];
const targets={reason:['iphone','project','unknown','reason'],defer:['defer'],summary:['summary']};
const stageOrder=['reason','defer','summary'];
function gate(report){
 const {candidate,accepted,quick,estimatedBaseTokens,rows}=report;
 if(!targets[candidate]||!Array.isArray(accepted)||accepted.some(x=>!targets[x]||stageOrder.indexOf(x)>=stageOrder.indexOf(candidate))||new Set(accepted).size!==accepted.length)throw Error('Invalid stage metadata');
 if(quick)return {status:'REVIEW_ONLY',reason:'Quick run cannot qualify a stage'};
 if(!estimatedBaseTokens||!['control','candidate'].every(a=>Number.isFinite(estimatedBaseTokens[a])&&estimatedBaseTokens[a]>0&&estimatedBaseTokens[a]<=200))return {status:'FAIL',reason:'Prompt budget'};
 if(!Array.isArray(rows)||rows.length!==2*cases.reduce((sum,c)=>sum+c.n,0))return {status:'INCOMPLETE',reason:'Missing trial rows'};
 const counts={};let missing=0;
 for(const c of cases){
  const count={control:0,candidate:0,total:c.n};
  for(const arm of ['control','candidate'])for(let trial=1;trial<=c.n;trial++){
   const matches=rows.filter(r=>r.case===c.id&&r.arm===arm&&r.trial===trial);
   if(matches.length!==1)return {status:'INCOMPLETE',reason:'Missing or duplicate trial '+c.id+'/'+arm+'/'+trial};
   const r=matches[0];
   if(r.error||r.finish!=='stop'||typeof r.answer!=='string'||!r.answer.trim())return {status:'INCOMPLETE',reason:'Invalid inference '+c.id+'/'+arm+'/'+trial};
   if(typeof r.pass!=='boolean')missing++;
   else if(r.pass)count[arm]++;
  }
  counts[c.id]=count;
 }
 if(missing)return {status:'REVIEW_REQUIRED',ungraded:missing};
 const target=targets[candidate];
 const improved=target.reduce((n,id)=>n+counts[id].candidate-counts[id].control,0)>0;
 // All target trials must pass, including factual tests at stage 1.
 const targetPassed=target.every(id=>counts[id].candidate===counts[id].total);
 // Require all six protected criteria to pass and retain previously accepted
 // target criteria. Check all other measured cases for numerical regression.
 const protectedCases=[...new Set([...regression,...accepted.flatMap(x=>targets[x])])];
 const failedProtected=protectedCases.filter(id=>counts[id].candidate!==counts[id].total);
 const regressed=cases.map(c=>c.id).filter(id=>counts[id].candidate<counts[id].control);
 return {status:improved&&targetPassed&&!failedProtected.length&&!regressed.length?'PASS':'FAIL',improved,targetPassed,failedProtected,regressed,counts};
}
const args=process.argv.slice(2);
if(args[0]==='--review'){
 if(args.length!==2)throw Error('Usage: --review <graded JSON file>');
 const result=gate(JSON.parse(fs.readFileSync(args[1],'utf8')));
 console.log(JSON.stringify(result,null,2));
 process.exitCode=result.status==='PASS'?0:1;
}else if(args[0]==='--self-test'){
 const assert=require('node:assert/strict');
 const rows=cases.flatMap(c=>['control','candidate'].flatMap(arm=>Array.from({length:c.n},(_,i)=>({case:c.id,arm,trial:i+1,finish:'stop',answer:'fixture',pass:!(arm==='control'&&c.id==='reason')}))));
 const report={candidate:'reason',accepted:[],quick:false,estimatedBaseTokens:{control:153,candidate:190},rows};
 assert.equal(gate(report).status,'PASS');
 const change=(id,arm,pass)=>rows.find(r=>r.case===id&&r.arm===arm).pass=pass;
 change('noise','candidate',false);assert.equal(gate(report).status,'FAIL');change('noise','candidate',true);
 change('reason','candidate',false);assert.equal(gate(report).status,'FAIL');change('reason','candidate',true);
 change('noise','candidate',null);assert.equal(gate(report).status,'REVIEW_REQUIRED');change('noise','candidate',true);
 assert.equal(gate({...report,quick:true}).status,'REVIEW_ONLY');
 assert.equal(gate({...report,estimatedBaseTokens:{control:153,candidate:201}}).status,'FAIL');
 assert.equal(gate({...report,rows:rows.slice(1)}).status,'INCOMPLETE');
 console.log('Gate self-test PASS');
}else{
 const candidate=args[0]||'reason';
 const accepted=args.slice(1).filter(x=>x!=='--quick');
 const quick=args.includes('--quick');
 if(!Object.hasOwn(additions,candidate)||accepted.some(x=>!Object.hasOwn(additions,x)||stageOrder.indexOf(x)>=stageOrder.indexOf(candidate))||new Set(accepted).size!==accepted.length)throw Error('Usage: node evaluation/diagnose_min_increment.cjs reason|defer|summary [previously accepted additions...] [--quick]');
 const prompts={control:[base,...accepted.map(x=>additions[x])].join('\n'),candidate:[base,...accepted.map(x=>additions[x]),additions[candidate]].join('\n')};
 const estimatedBaseTokens=Object.fromEntries(Object.entries(prompts).map(([k,v])=>[k,estimateTokens(v)]));
 for(const [arm,n] of Object.entries(estimatedBaseTokens))if(n>200)throw Error(arm+' exceeds estimated 200-token base budget; stop; no candidate accepted');
 (async()=>{
  const report={model:config.model,candidate,accepted,estimatedBaseTokens,temperature:persona.groundedTemperature,quick,prompts,rows:[]};
  console.log(JSON.stringify({...report,rows:undefined,gate:{target:targets[candidate],protected:regression,requiresAllTargetAndProtected:true,noMeasuredRegression:true}}));
  for(const c of cases){
   const count=quick?1:c.n;
   for(let i=0;i<count;i++)for(const arm of i%2?['candidate','control']:['control','candidate']){
    const started=Date.now();let row;
    try{
     const system=prompts[arm]+(c.facts?'\nDữ kiện tham khảo: '+c.facts:'');
     const response=await adapter.chat([{role:'system',content:system},...(c.history||[]),{role:'user',content:c.q}],{temperature:persona.groundedTemperature,maxTokens:config.maxTokens,tools:[],signal:AbortSignal.timeout(60000)});
     row={case:c.id,trial:i+1,arm,ms:Date.now()-started,finish:response.finishReason,answer:response.content||'',rubric:c.rubric,pass:null};
    }catch(e){row={case:c.id,trial:i+1,arm,error:e.message,pass:null};}
    report.rows.push(row);console.log(JSON.stringify(row));
   }
  }
  const file=path.join(os.tmpdir(),'ben-min-review-'+candidate+'-'+Date.now()+'.json');
  fs.writeFileSync(file,JSON.stringify(report,null,2),{flag:'wx'});
  console.log('REVIEW_FILE: '+file);
  console.log(JSON.stringify(gate(report)));
  console.log('Manual review: grade each row pass:true or pass:false using its rubric. Then run --review <file>. No automatic promotion or production changes.');
 })().catch(e=>{console.error(e.message);process.exitCode=1;});
}
