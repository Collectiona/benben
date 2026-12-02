'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {recentHistory,relevantHistory,boundedEvidence}=require('../context_budget');
const {createMemoryService}=require('../memory_service');
const {createConfig}=require('../../config/runtime');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto');
function service(root,extra={}) {return createMemoryService({CONFIG:createConfig(root,{}),fs,path,stripJarvisPrefix:s=>s,normalizeText:s=>s.toLowerCase(),keywordScore:(q,t)=>t.includes(q)?1:0,cosine:(a,b)=>a[0]*b[0]+a[1]*b[1],textHash:t=>crypto.createHash('sha256').update(t).digest('hex'),...extra});}
test('context keeps recent complete turns and never splits an old turn',()=>{
 const h=[{role:'user',content:'x'.repeat(100)},{role:'assistant',content:'old'},{role:'user',content:'new'},{role:'assistant',content:'ok'}];
 assert.deepEqual(recentHistory(h,{maxChars:5}),h.slice(-2));assert.deepEqual(recentHistory(h,{maxChars:4}),[]);
});
test('history context keeps related follow-ups but omits an unrelated new topic',()=>{
 const h=[{role:'user',content:'Trời đang mưa to, ra ngoài tôi nên mang gì?'},{role:'assistant',content:'Nên mang áo mưa và giày chống trơn trượt.'}];
 assert.deepEqual(relevantHistory(h,'Tôi hơi mệt hôm nay.'),[]);
 assert.deepEqual(relevantHistory(h,'Còn giày thì sao?'),h);
 assert.deepEqual(relevantHistory(h,'Thế còn cái kia?'),h);
 assert.deepEqual(relevantHistory([{role:'user',content:'What should I bring in heavy rain?'},{role:'assistant',content:'Bring a raincoat.'}],'I feel tired today.'),[]);
 assert.deepEqual(relevantHistory([{role:'user',content:'The documentation is clear and useful.'},{role:'assistant',content:'The guide is good.'}],'I had a good day.'),[]);
});
test('evidence budget preserves complete records and source correspondence',()=>{
 const hits=[{file:'a',text:'x'.repeat(500)},{file:'b',text:'fact'}];assert.deepEqual(boundedEvidence(hits,100),hits.slice(1));
});
test('ranking deduplicates repeated facts before top K',()=>{
 const s=service('root');const hits=s.rankEntries('Polaris',[{text:'Polaris code',file:'a'},{text:'Polaris code',file:'b'},{text:'Polaris color',file:'c'}],null);assert.equal(hits.length,2);
});
test('retrieval reads injected files, caches identical vectors once and handles missing evidence',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ben-memory-'));fs.mkdirSync(path.join(root,'memory'));let docs=0;
 try {const s=service(root,{readMemoryFile:async p=>p.endsWith('projects.md')?'# Test\n- Polaris code\n- Polaris code\n- Amber color': '',embedTexts:async (texts,prefix)=>{if(prefix.includes('document'))docs+=texts.length;return texts.map(t=>t.includes('Polaris')?[1,0]:[0,1]);}});
 assert.equal((await s.searchMemory('Polaris')).length,1);assert.equal(docs,2);await s.searchMemory('Polaris');assert.equal(docs,2);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('follow-up answer receives contextual query and bounded evidence',async()=>{
 let messages;const s=service('root',{chat:async m=>{messages=m;return {content:'ABC'}},cleanAnswer:s=>s});
 const a=await s.answerFromMemory('Còn mã?', [{file:'a.md',text:'Polaris code ABC'},{file:'b.md',text:'x'.repeat(9000)}],[{role:'user',content:'Polaris'}]);assert.match(messages.at(-1).content,/Polaris/);assert.match(a,/a\.md/);assert.doesNotMatch(a,/b\.md/);
});
test('memory voice uses shared persona and spoken style without a fixed answer length',async()=>{
 let messages;const s=service('root',{chat:async m=>{messages=m;return {content:'Tôi sẽ xem xét.'}},cleanAnswer:x=>x,compactVoiceAnswer:x=>x});
 const answer=await s.answerFromMemory('Cậu nghĩ sao?', [{file:'projects.md',line:2,text:'Atlas runs locally.'}], [], true);
 assert.equal(answer,'Tôi sẽ xem xét.');
 assert.match(messages[0].content,/quản gia riêng của cậu chủ/);
 assert.match(messages[1].content,/Câu trả lời được đọc thành tiếng; dùng câu văn tự nhiên/);
 assert.doesNotMatch(messages[1].content,/1–3 câu|mặc định trả lời ngắn/);
 assert.match(messages[1].content,/Chỉ trả lời bằng thông tin được chứng minh trực tiếp/);
});
test('questions about the user’s current emotional state use memory evidence rather than model guesses',()=>{
 const {memoryQuestionKind}=service('root');
 assert.equal(memoryQuestionKind('Hôm nay tôi thấy thế nào?'),'strong');
 assert.equal(memoryQuestionKind('Tâm trạng của tôi bây giờ ra sao?'),'strong');
 assert.equal(memoryQuestionKind('How am I feeling today?'),'strong');
 assert.equal(memoryQuestionKind('Vì sao lá rụng đổi màu vào mùa thu?'),false);
});

test('natural project inventory questions enter the Memory evidence route',()=>{
 const {memoryQuestionKind,isMemoryInventoryQuestion}=service('root');
 const prompts=[
  'Dự án của chúng ta đang sử dụng những công nghệ gì?',
  'What technologies does our project use?',
  'Những thành phần nào đang có trong hệ thống hiện tại?'
 ];
 for(const prompt of prompts){
  assert.equal(isMemoryInventoryQuestion(prompt),true,prompt);
  assert.equal(memoryQuestionKind(prompt),'strong',prompt);
 }
 assert.equal(memoryQuestionKind('Công nghệ SQLite dùng để làm gì?'),false);
});

test('lexical conditioning uses source files, refreshes edits, and never calls embedding',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ben-peek-'));fs.mkdirSync(path.join(root,'memory'));
 const p=path.join(root,'memory','projects.md');fs.writeFileSync(p,'- Polaris uses SQLite\n');let reads=0;
 try {
   const m=service(root,{readMemoryFile:async f=>{reads++;return fs.promises.readFile(path.join(root,f),'utf8');},embedTexts:async()=>{throw Error('must not embed');}});
   assert.deepEqual((await m.peekMemory('Polaris')).map(e=>e.text),['Polaris uses SQLite']);
   assert.deepEqual(await m.peekMemory('unrelated'),[]);assert.equal(reads,1); // missing provenance is detected locally; empty results skip it
   fs.writeFileSync(p,'- Polaris uses PostgreSQL\n');
   assert.deepEqual((await m.peekMemory('Polaris')).map(e=>e.text),['Polaris uses PostgreSQL']);assert.equal(reads,2); // changed source refreshed; absent journal is not repeatedly queried
   fs.unlinkSync(p);assert.deepEqual(await m.peekMemory('Polaris'),[]);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('project inventory questions retrieve all matching trusted evidence beyond the ordinary top K',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ben-memory-inventory-'));fs.mkdirSync(path.join(root,'memory'));
 const query='Dự án của chúng ta đang sử dụng những công nghệ gì?';
 const facts=['Node.js','Express','SQLite','LM Studio','Qwen3-4B','MCP','Whisper','Windows UI Automation'].map(name=>`Dự án chúng ta sử dụng ${name}.`);
 fs.writeFileSync(path.join(root,'memory','projects.md'),facts.map(text=>'- '+text).join('\n')+'\n');
 fs.writeFileSync(path.join(root,'memory','change_history.jsonl'),facts.map(newText=>JSON.stringify({file:'projects.md',newText,source_type:'user_confirmed'})+'\n').join(''));
 const stop=new Set(['những','chúng','ta','đang','gì','của','các']);
 const tokens=text=>String(text).toLocaleLowerCase('vi').normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(x=>x.length>=2&&!stop.has(x));
 const s=service(root,{keywordScore:(q,t)=>{const a=[...new Set(tokens(q))],b=new Set(tokens(t));return a.length?a.filter(x=>b.has(x)).length/a.length:0;},readMemoryFile:async p=>fs.promises.readFile(path.join(root,p),'utf8')});
 try{
  const hits=await s.peekMemory(query);
  assert.equal(s.isMemoryInventoryQuestion(query),true);
  assert.equal(hits.length,8);
  assert.ok(hits.every(hit=>hit.source_type==='user_confirmed'));
  assert.ok(hits.some(hit=>hit.text.includes('Whisper')));
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('provenance snapshot refreshes when the journal changes and never promotes an untrusted source',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ben-provenance-'));fs.mkdirSync(path.join(root,'memory'));
 fs.writeFileSync(path.join(root,'memory','projects.md'),'- Polaris uses SQLite\n');
 const journal=path.join(root,'memory','change_history.jsonl');
 const event=source=>JSON.stringify({file:'projects.md',newText:'Polaris uses SQLite',source_type:source})+'\n';
 fs.writeFileSync(journal,event('user_confirmed'));let reads=0;
 try {
   const m=service(root,{readMemoryFile:async f=>{reads++;return fs.promises.readFile(path.join(root,f),'utf8');}});
   assert.equal((await m.peekMemory('Polaris'))[0].source_type,'user_confirmed');assert.equal(reads,2);
   assert.equal((await m.peekMemory('Polaris'))[0].source_type,'user_confirmed');assert.equal(reads,2);
   fs.writeFileSync(journal,event('model_inference'));
   assert.equal((await m.peekMemory('Polaris'))[0].source_type,'model_inference');assert.equal(reads,3);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('retrieval rejects unsupported high cosine and admits phrase-supported lexical evidence',()=>{
 const s=service('root',{keywordScore:(q,t)=>q.includes('dự án')&&t.includes('dự án')?1/3:0.25,cosine:()=>0.99});
 const rows=[{text:'dự án Polaris dùng SQLite',file:'projects.md',vector:[1,0]},{text:'phát triển ứng dụng Atlas',file:'projects.md',vector:[1,0]}];
 assert.deepEqual(s.rankEntries('dự án dùng công nghệ gì',rows,null).map(x=>x.text),[rows[0].text]);
 assert.deepEqual(s.rankEntries('dự án dùng công nghệ gì',rows,[1,0]).map(x=>x.text),[rows[0].text]);
 assert.equal(s.rankEntries('ai dẫn dắt phát triển iPhone',rows,[1,0]).length,0);
});
