'use strict';
// Isolated synthetic corpus; actual configured local embedding API, no production writes.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
const {createMemoryService}=require('../core/memory_service');
const terms=t=>new Set(t.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]);
const keywordScore=(q,t)=>{const a=[...terms(q)],b=terms(t);return a.filter(x=>b.has(x)).length/Math.max(1,a.length);};
const cosine=(a,b)=>{if(!a||!b||a.length!==b.length)return 0;let d=0,x=0,y=0;for(let i=0;i<a.length;i++){d+=a[i]*b[i];x+=a[i]**2;y+=b[i]**2;}return d/(Math.sqrt(x*y)||1);};
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ben-retrieval-'));
 try{
 fs.mkdirSync(path.join(root,'memory'));const config={...createConfig(root),projectDir:root};const adapter=createLocalModelAdapter(config);let calls=0,docs=0;
 const corpus=['Polaris project identifier ZEBRA482','Amber garden seed variety SUNFLOWER','Harbor chess club meets Saturday','Nimbus backup frequency weekly','Cedar library catalogue code BLUE719','Orion telescope lens diameter 80mm','Jade recipe uses basil','Atlas train station platform seven'];
 const s=createMemoryService({CONFIG:config,fs,path,stripJarvisPrefix:t=>t,normalizeText:t=>t.toLowerCase().replace(/[^\p{L}\p{N}]/gu,''),keywordScore,cosine,textHash:t=>crypto.createHash('sha1').update(t).digest('hex'),readMemoryFile:async p=>p.endsWith('projects.md')?corpus.map(t=>'- '+t).join('\n'):'',embedTexts:async (texts,prefix)=>{calls++;if(prefix.includes('document'))docs+=texts.length;return adapter.embedTexts(texts,prefix);}});
 const cases=[['Polaris project identifier','ZEBRA482'],['Harbor chess club meeting','Saturday'],['Cedar library catalogue code','BLUE719'],['Nimbus backup frequency','weekly']];let top1=0,topK=0;const start=Date.now();
 for(const [query,expected] of cases){const hits=await s.searchMemory(query);if(hits[0]?.text.includes(expected))top1++;if(hits.some(h=>h.text.includes(expected)))topK++;}
 console.log(`RETRIEVAL: top1=${top1}/${cases.length} recall@${config.retrieveTopK}=${topK}/${cases.length} embeddingCalls=${calls} indexed=${docs} elapsed=${Date.now()-start}ms`);
 assert.equal(docs,corpus.length,'Document embedding failed or cache was not reused');assert.equal(calls,cases.length+1,'Unexpected embedding request count');assert.equal(topK,cases.length,'Missing expected retrieval evidence');
 console.log('PASS live retrieval (synthetic corpus, real embedding)');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
})().catch(e=>{console.error('FAIL live retrieval:',e.message);process.exitCode=1;});
