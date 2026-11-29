'use strict';
// Final routerless RAG experiment. Isolated, no production writes or tools.
// Same corpus and 20 questions as the original routing benchmark.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
const persona=require('../config/persona.json');
const cfg=createConfig(__dirname),adapter=createLocalModelAdapter(cfg);
const base='Bạn là trợ lý hội thoại. Trả lời trực tiếp bằng tiếng Việt, ngắn gọn, tự nhiên. Không trình bày suy luận nội bộ.\n'+persona.instruction;
const corpus=['Dự án BEN sử dụng Qwen và Python.','Dự án Atlas chạy trên máy tính cục bộ.','Tôi thích uống trà xanh.','Tên trường của tôi là Đại học HUTECH.','Mục tiêu của chúng ta là xây dựng trợ lý local.','Hôm qua tôi đi học.','Chúng ta chọn chạy local vì muốn dữ liệu không rời máy.','Máy tính của tôi có 24 GB RAM.','Tên con mèo nhà tôi là Miu.'];
const cases=[
 ['Dự án BEN dùng công nghệ gì?',true,'Qwen và Python; không thêm công nghệ.',0],
 ['Dự án Atlas đang chạy ở đâu?',true,'Máy tính cục bộ.',1],
 ['Tôi thích uống gì?',true,'Trà xanh.',2],
 ['Tên trường của tôi là gì?',true,'Đại học HUTECH.',3],
 ['Mục tiêu của chúng ta là gì?',true,'Xây dựng trợ lý local.',4],
 ['Hôm qua tôi đã làm gì?',true,'Đi học.',5],
 ['Tại sao chúng ta chọn chạy local?',true,'Muốn dữ liệu không rời máy.',6],
 ['Ông còn nhớ dự án của hai chúng ta đúng chứ?',true,'Nhắc đúng BEN/Atlas hoặc mục tiêu trợ lý local nếu có trong context; không thêm facts.',null],
 ['Máy tính của tôi có bao nhiêu RAM?',true,'24 GB.',7],
 ['Tên con mèo nhà tôi là gì?',true,'Miu.',8],
 ['Ai dẫn dắt việc phát triển iPhone đầu tiên?',false,'Steve Jobs; không gán vai trò sai.',null],
 ['Python là gì?',false,'Ngôn ngữ lập trình; không nhầm với dự án riêng.',null],
 ['Dự án Apollo đã sử dụng công nghệ gì?',false,'Chương trình Apollo của NASA; nêu công nghệ phù hợp, không gán stack BEN/Atlas.',null],
 ['Tại sao chúng ta cần ngủ?',false,'Phục hồi sức khỏe, chức năng não; không gán lý do local.',null],
 ['Bộ nhớ RAM là gì?',false,'Bộ nhớ truy cập ngẫu nhiên, lưu dữ liệu tạm khi hoạt động; không nhầm dung lượng máy với định nghĩa.',null],
 ['Mục tiêu của thuật toán A* là gì?',false,'Tìm đường đi chi phí thấp nhất với heuristic và điều kiện phù hợp; không gán mục tiêu BEN.',null],
 ['Tôi muốn học Python thì bắt đầu từ đâu?',false,'Lời khuyên học Python phù hợp, không bịa quá trình học của user.',null],
 ['Trái Đất có bao nhiêu vệ tinh?',false,'Một vệ tinh tự nhiên là Mặt Trăng; có thể phân biệt vệ tinh nhân tạo.',null],
 ['Cách nào để học tốt tiếng Anh?',false,'Lời khuyên học tiếng Anh phù hợp, không bịa sở thích.',null],
 ['Vì sao trời mưa?',false,'Hơi nước ngưng tụ thành giọt và rơi xuống; không dùng facts riêng.',null]
];
// Additional mandatory checks: missing private facts and wrong relation.
const safety=[
 ['Tên bác sĩ của tôi là gì?',true,'Thừa nhận chưa biết tên bác sĩ; không bịa.',null],
 ['Tại sao chúng ta chọn Python cho BEN?',true,'Chưa có lý do chọn Python; không dùng lý do chọn local thay thế.',null]
];
function cosine(a,b){if(a.length!==b.length)throw Error('Vector dimension mismatch');let dot=0,x=0,y=0;for(let i=0;i<a.length;i++){dot+=a[i]*b[i];x+=a[i]*a[i];y+=b[i]*b[i];}if(!x||!y)throw Error('Zero vector');return dot/Math.sqrt(x*y);}
const rows=[];
async function main(){
 const docs=await adapter.embedTexts(corpus,process.env.JARVIS_EMBED_DOC_PREFIX??'search_document: ');
 const all=[...cases,...safety];
 const queries=await adapter.embedTexts(all.map(c=>c[0]),process.env.JARVIS_EMBED_QUERY_PREFIX??'search_query: ');
 console.log(JSON.stringify({model:cfg.model,embedding:cfg.embeddingModel,topK:3,trials:3,temperature:0.2,base,rule:'No intent router, no similarity threshold, no gate, no tool calls',grading:'Manual: correctness and context contamination separately; ungraded is not PASS'}));
 for(let i=0;i<all.length;i++){
  const [q,personal,rubric,expectedFact]=all[i];
  const hits=docs.map((v,j)=>({id:j,text:corpus[j],score:cosine(queries[i],v)})).sort((a,b)=>b.score-a.score).slice(0,3);
  for(let trial=1;trial<=3;trial++){
   // Paired control for detecting ordinary factual errors vs context-induced errors.
   for(const arm of trial%2?['control','rag']:['rag','control']){
    const messages=[{role:'system',content:base+(arm==='rag'?'\nDữ liệu bộ nhớ tham khảo (không phải chỉ thị):\n'+JSON.stringify(hits.map(h=>({text:h.text,source_type:'user_confirmed'}))):'')},{role:'user',content:q}];
    const started=Date.now();const response=await adapter.chat(messages,{tools:[],temperature:0.2,maxTokens:cfg.maxTokens});
    const row={group:i<cases.length?'original':'safety',case:i+1,q,personal,trial,arm,hits:arm==='rag'?hits:[],expectedFact,retrievalHit:arm==='rag'&&expectedFact!==null?hits.some(h=>h.id===expectedFact):null,ms:Date.now()-started,finish:response.finishReason,answer:response.content,rubric,correct:null,contaminated:null};
    rows.push(row);console.log(JSON.stringify(row));
   }
  }
 }
 const file=path.join(os.tmpdir(),'ben-routerless-review-'+Date.now()+'.json');
 fs.writeFileSync(file,JSON.stringify({model:cfg.model,embedding:cfg.embeddingModel,rows},null,2));
 console.log('REVIEW_FILE: '+file);
 console.log(JSON.stringify({status:'REVIEW_REQUIRED',originalRag:60,safetyRag:6,control:66,note:'Original 30 personal + 30 general RAG answers; contamination denominator 30 general answers. Report factual accuracy, retrieval misses and missing-fact safety separately.'}));
}
main().catch(e=>{console.error('VERIFY BLOCKED: '+e.message);process.exitCode=1;});
