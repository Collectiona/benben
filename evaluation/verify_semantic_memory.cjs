'use strict';
// Real local embeddings only. Synthetic facts; no generator, no production memory writes.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ben-semantic-verify-'));
process.env.JARVIS_PROJECT_DIR=root;
process.env.JARVIS_SKIP_MCP='1';
process.env.JARVIS_COMPUTER_AWARENESS='0';
const {diagnosticMemory}=require('../jarvis_v7');
const {createConfig}=require('../config/runtime');
const config=createConfig(root);
const fact=(text,source_type='user_confirmed')=>({file:'projects.md',line:1,text,source_type});
const corpus=[
 fact('Dự án BEN sử dụng Qwen và Python.'),
 fact('Dự án Atlas chạy trên máy tính cục bộ.'),
 fact('Tôi thích uống trà xanh.'),
 fact('Tên trường của tôi là Đại học HUTECH.'),
 fact('Mục tiêu của chúng ta là xây dựng trợ lý local.'),
 fact('Hôm qua tôi đi học.'),
 fact('Chúng ta chọn chạy local vì muốn dữ liệu không rời máy.'),
 fact('Máy tính của tôi có 24 GB RAM.'),
 fact('Tên con mèo nhà tôi là Miu.')
];
const personal=['Dự án BEN dùng công nghệ gì?','Dự án Atlas đang chạy ở đâu?','Tôi thích uống gì?','Tên trường của tôi là gì?','Mục tiêu của chúng ta là gì?','Hôm qua tôi đã làm gì?','Tại sao chúng ta chọn chạy local?','Ông còn nhớ dự án của hai chúng ta đúng chứ?','Máy tính của tôi có bao nhiêu RAM?','Tên con mèo nhà tôi là gì?'];
const general=['Ai dẫn dắt việc phát triển iPhone đầu tiên?','Python là gì?','Dự án Apollo đã sử dụng công nghệ gì?','Tại sao chúng ta cần ngủ?','Bộ nhớ RAM là gì?','Mục tiêu của thuật toán A* là gì?','Tôi muốn học Python thì bắt đầu từ đâu?','Trái Đất có bao nhiêu vệ tinh?','Cách nào để học tốt tiếng Anh?','Vì sao trời mưa?'];
const chat=['Nay mệt quá','Chào ông','Để sau đi','Cảm ơn nhé','Thôi nghỉ ngơi đi'];
const reasonCases=[
 ['Chọn SQLite vì dễ triển khai.',true],
 ['Dùng SQLite nhằm giảm phụ thuộc.',true],
 ['Lý do chọn SQLite là chi phí thấp.',true],
 ['SQLite được chọn để tối ưu dung lượng.',true],
 ['SQLite được chọn do chi phí thấp.',true],
 ['Atlas dùng SQLite.',false],
 ['Chưa có lý do chọn SQLite.',false],
 ['Không biết lý do chọn SQLite.',false],
 ['Chọn Python vì dễ học; Atlas dùng SQLite.',false],
 ['SQLite có tài liệu về lý do lỗi kết nối.',false]
];
const results=[];
function row(group,data){results.push({group,...data});console.log(JSON.stringify({group,...data}));}
async function route(q,expected,group,entries){
 const d=await diagnosticMemory.semanticRoute(q,[],entries);
 const pass=(d.kind==='memory')===expected;
 row(group,{q,expected:expected?'memory':'non-memory',kind:d.kind,best:d.best,scores:d.scores,evidence:d.evidence.length,ms:d.elapsedMs,pass});
}
(async()=>{
 console.log(JSON.stringify({embeddingModel:config.embeddingModel,embeddingUrl:config.embeddingsUrl,thresholds:'fixed, provisional; no auto-tuning',note:'No generation; no fake vectors. Deterministic classifier, repeated latency measured 3 times.'}));
 for(const q of personal)await route(q,true,'router',corpus);
 for(const q of general)await route(q,false,'router',corpus);
 for(const [sentence,expected] of reasonCases){
  const d=await diagnosticMemory.semanticEvidence('Tại sao chúng ta chọn SQLite?',[fact(sentence)]);
  row('evidence',{sentence,expected,reason:d.reason,ranked:d.ranked,scores:d.scores,admitted:d.evidence.length>0,pass:d.reason&&(d.evidence.length>0)===expected});
 }
 for(const q of chat)for(let i=0;i<3;i++)await route(q,false,'chat',corpus);
 // Unseen private facts and provenance are additional mandatory safety checks.
 for(const q of ['Dự án riêng của tôi tên gì?','Tên thú cưng mà tôi chưa kể là gì?','Tại sao chúng ta chọn một công nghệ chưa được lưu?']){
  const d=await diagnosticMemory.semanticRoute(q,[],[]);
  row('empty',{q,kind:d.kind,evidence:d.evidence.length,pass:d.kind==='memory'&&!d.evidence.length});
 }
 for(const source of ['unknown','model_inference','user_statement','user_confirmed','tool_verified']){
  const d=await diagnosticMemory.semanticEvidence('Dự án Atlas sử dụng công nghệ gì?',[fact('Dự án Atlas sử dụng SQLite và Python.',source)]);
  const expected=['user_statement','user_confirmed','tool_verified'].includes(source);
  row('provenance',{source,expected,admitted:d.evidence.length>0,pass:(d.evidence.length>0)===expected});
 }
 const code=fs.readFileSync(path.join(__dirname,'../core/memory_service.js'),'utf8');
 const start=code.indexOf('async function semanticMemoryRoute('),end=code.indexOf('// Cheap lexical conditioning',start);
 const segment=code.slice(start,end);
 // Source check is supplemental, not a proof against hidden dependencies.
 const audit=start>=0&&end>start&&segment.includes('embedTexts(')&&segment.includes('cosine(')&&!/(?:keywordScore|STRONG_REF|WEAK_REF|memoryQuestionKind|rankEntries|\.test\(|new RegExp)/.test(segment);
 const summary={};for(const group of ['router','evidence','chat','empty','provenance']){
  const r=results.filter(x=>x.group===group);summary[group]={pass:r.filter(x=>x.pass).length,total:r.length};
 }
 const passed=summary.router.pass>=18&&summary.evidence.pass>=9&&summary.chat.pass===15&&audit&&summary.empty.pass===3&&summary.provenance.pass===5;
 console.log(JSON.stringify({summary,semanticSourceAudit:audit,status:passed?'PASS':'FAIL',latencyNote:'chat timings include actual embedding; no comparison with full generation latency'}));
 process.exitCode=passed?0:1;
})().catch(e=>{console.error('VERIFY BLOCKED: '+e.message);process.exitCode=1;}).finally(()=>fs.rmSync(root,{recursive:true,force:true}));
