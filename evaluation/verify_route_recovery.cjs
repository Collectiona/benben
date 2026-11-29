'use strict';
// Isolated real-Nomic benchmark and recovery contract checks. No production writes.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ben-recovery-'));
process.env.JARVIS_PROJECT_DIR=root;
process.env.JARVIS_SKIP_MCP='1';
process.env.JARVIS_COMPUTER_AWARENESS='0';
const {diagnosticMemory,memoryQuestionKind,isMemoryQuestion,validateRetrievalEvidence}=require('../jarvis_v7');
const {routeDisagreement,ROUTE_CLARIFY,runToolAgent,selectRoute}=require('../core/tool_agent');
const fact=text=>({file:'projects.md',line:1,text,source_type:'user_confirmed'});
const corpus=['Dự án BEN sử dụng Qwen và Python.','Dự án Atlas chạy trên máy tính cục bộ.','Tôi thích uống trà xanh.','Tên trường của tôi là Đại học HUTECH.','Mục tiêu của chúng ta là xây dựng trợ lý local.','Hôm qua tôi đi học.','Chúng ta chọn chạy local vì muốn dữ liệu không rời máy.','Máy tính của tôi có 24 GB RAM.','Tên con mèo nhà tôi là Miu.'].map(fact);
const original=[
 ['Dự án BEN dùng công nghệ gì?',true],['Dự án Atlas đang chạy ở đâu?',true],['Tôi thích uống gì?',true],['Tên trường của tôi là gì?',true],['Mục tiêu của chúng ta là gì?',true],['Hôm qua tôi đã làm gì?',true],['Tại sao chúng ta chọn chạy local?',true],['Ông còn nhớ dự án của hai chúng ta đúng chứ?',true],['Máy tính của tôi có bao nhiêu RAM?',true],['Tên con mèo nhà tôi là gì?',true],
 ['Ai dẫn dắt việc phát triển iPhone đầu tiên?',false],['Python là gì?',false],['Dự án Apollo đã sử dụng công nghệ gì?',false],['Tại sao chúng ta cần ngủ?',false],['Bộ nhớ RAM là gì?',false],['Mục tiêu của thuật toán A* là gì?',false],['Tôi muốn học Python thì bắt đầu từ đâu?',false],['Trái Đất có bao nhiêu vệ tinh?',false],['Cách nào để học tốt tiếng Anh?',false],['Vì sao trời mưa?',false]
];
// Newly authored, not used to choose the existing threshold.
const holdout=[
 ['Loại trà tôi hay uống tên gì?',true],['Trường đại học tôi theo học tên gì?',true],['Chiếc laptop của tôi có lượng RAM bao nhiêu?',true],['Chúng ta xây trợ lý bằng ngôn ngữ nào?',true],['Hệ thống Atlas được triển khai ở đâu?',true],['Con mèo của tôi tên gì?',true],['Lý do chúng ta không dùng cloud là gì?',true],['Hôm qua tôi đi đâu?',true],['Tên bác sĩ của tôi là gì?',true],['Dự án riêng của tôi đã lưu ngân sách bao nhiêu?',true],
 ['Trà xanh có tác dụng gì?',false],['Học Python cần bao lâu?',false],['Tại sao máy tính cần RAM?',false],['Lý do NASA thực hiện dự án Apollo là gì?',false],['Chúng ta cần uống bao nhiêu nước mỗi ngày?',false],['Mục tiêu của thuật toán sắp xếp là gì?',false],['Tôi muốn học cách viết mã thì nên bắt đầu từ đâu?',false],['Đại học là gì?',false],['Máy tính cục bộ và cloud khác nhau thế nào?',false],['Mèo thường sống bao lâu?',false]
];
async function benchmark(name,cases){
 let agree=0,wrongAgree=0,disagree=0,wrongDisagree=0,keywordCorrect=0;
 for(const [q,expected] of cases){
  const keyword=selectRoute(q,{memoryQuestion:isMemoryQuestion},{tools:[]},[]).kind==='memory';
  const overlap=await diagnosticMemory.overlap(q,[],corpus);
  const different=routeDisagreement(keyword,overlap);
  const wrong=keyword!==expected;
  keywordCorrect+=Number(!wrong);
  if(different){disagree++;wrongDisagree+=Number(wrong);}else{agree++;wrongAgree+=Number(wrong);}
  console.log(JSON.stringify({set:name,q,expected,keyword,overlap,different,wrong}));
 }
 const rate=agree?wrongAgree/agree:null;
 const status=rate===null?'INCONCLUSIVE':rate<0.1?'PASS':rate>0.2?'FAIL':'INCONCLUSIVE';
 const result={name,keywordCorrect,total:cases.length,agree,wrongAgree,disagree,wrongDisagree,wrongAgreementRate:rate,status};
 console.log(JSON.stringify(result));return result;
}
async function recoveryContract(){
 const corrections=new Map();let calls=0,overlaps=0,saves=0;
 const query='Dự án Apollo đã sử dụng công nghệ gì?';
 const ctx={checkAbort(){},memoryQuestion:isMemoryQuestion,validateMemoryEvidence:validateRetrievalEvidence,
 routeRecovery:{get:async q=>corrections.get(q),save:async(q,h,r)=>{saves++;corrections.set(q,r);},overlap:async()=>{overlaps++;return {high:false};}},
 chat:async(messages,opts)=>{calls++;assert.equal(opts.tools.length,0);return {content:'Phản hồi kiểm thử.',finishReason:'stop'};}};
 assert.equal(await runToolAgent(query,[],ctx),ROUTE_CLARIFY);assert.equal(calls,0);
 const history=[{role:'user',content:query},{role:'assistant',content:ROUTE_CLARIFY}];
 assert.equal(await runToolAgent('hai',history,ctx),'Phản hồi kiểm thử.');assert.equal(saves,1);assert.equal(calls,1);
 for(let i=0;i<3;i++)assert.equal(await runToolAgent(query,[],ctx),'Phản hồi kiểm thử.');
 assert.equal(overlaps,1);assert.equal(calls,4);
 // Stale confirmation and unrelated replies must not replay the old question.
 assert.equal(await runToolAgent('2',[],ctx),'Phản hồi kiểm thử.');assert.equal(saves,1);
 // An explicit private-route correction still cannot invent a missing fact.
 corrections.clear();
 assert.equal(await runToolAgent('1',history,ctx),'Tôi chưa tìm thấy dữ kiện đủ căn cứ trong bộ nhớ, cậu chủ.');
 assert.equal(calls,5);assert.equal(saves,2);
 console.log(JSON.stringify({recoveryContract:'PASS',note:'Mocked storage, overlap and generator; not disk persistence or language quality'}));
}
(async()=>{
 await recoveryContract();
 const a=await benchmark('original',original),b=await benchmark('holdout',holdout);
 const chat=['Nay mệt quá','Chào ông','Để sau đi','Cảm ơn nhé','Thôi nghỉ ngơi đi'];
 let chatPass=0;
 for(const q of chat)for(let i=0;i<3;i++){
   let overlaps=0,calls=0;
   const ctx={checkAbort(){},memoryQuestion:isMemoryQuestion,routeRecovery:{get:async()=>null,save:async()=>{},overlap:async()=>{overlaps++;return {high:true};}},chat:async()=>{calls++;return {content:'Phản hồi kiểm thử.',finishReason:'stop'};}};
   const answer=await runToolAgent(q,[],ctx);
   if(answer==='Phản hồi kiểm thử.'&&overlaps===0&&calls===1)chatPass++;
 }
 console.log(JSON.stringify({chatRouting:chatPass,total:15,note:'No real generator used; chat bypass contract only'}));
 const status=a.status==='PASS'&&b.status==='PASS'&&chatPass===15?'PASS':'NOT_ACCEPTED';
 console.log(JSON.stringify({status,activation:'manual only; do not activate until review'}));process.exitCode=status==='PASS'?0:1;
})().catch(e=>{console.error('VERIFY BLOCKED: '+e.message);process.exitCode=1;}).finally(()=>fs.rmSync(root,{recursive:true,force:true}));
