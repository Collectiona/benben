'use strict';
// F1-F5: read-only ablation; no runtime modifications, memory reads, or tool execution.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {createConfig}=require('../config/runtime');
const {createLocalModelAdapter}=require('../adapters/local_model');
const {makePrompt}=require('../core/tool_agent');
const {createRegistry}=require('../core/tool_registry');
const config=createConfig(path.resolve(__dirname,'..'));
const adapter=createLocalModelAdapter(config);
const never=()=>{throw Error('Diagnostic must not execute tools');};
const ctx={voice:true,getTime:never,recallMemory:never};
if(process.env.JARVIS_ADAPTIVE_SPEECH==='1')ctx.clarifySpeech=never;
const registry=createRegistry(ctx);
const full=makePrompt(ctx);
const baseline='Bạn là trợ lý. Trả lời câu hỏi.';
const source=fs.readFileSync(require.resolve('../core/tool_agent'),'utf8').replace(/\r\n?/g,'\n'); // JS template literals normalize source line endings.
// Extract the exact existing literals, not an independently rewritten prompt.
const selection=source.match(/^const SELECTION_PROMPT = ('(?:[^'\\]|\\.)*');$/m);
const anchor=source.match(/^const STYLE_ANCHOR = (\x60[^\x60]*\x60);$/m);
assert.ok(selection&&anchor,'Prompt source layout changed: inspect before running ablation');
const corePrompt=selection[1].slice(1,-1);
const style=anchor[1].slice(1,-1);
assert.ok(full.startsWith(corePrompt)&&full.endsWith(style),'Prompt extraction mismatch');
assert.ok(!/\\/.test(corePrompt+style),'Prompt literals contain escapes; extraction must be reviewed');
const noAnchor=full.slice(0,-style.length);
const firstSentenceEnd=style.indexOf('; JARVIS là tên hệ thống.');
assert.ok(firstSentenceEnd>=0,'Identity boundary changed');
const identityEnd=firstSentenceEnd+'; JARVIS là tên hệ thống.'.length;
const identity=style.slice(0,identityEnd);
const exampleStart=style.indexOf('\nVí dụ về cách diễn đạt');
assert.ok(exampleStart>identityEnd,'Example boundary changed');
const styleRules=style.slice(identityEnd,exampleStart);
const examples=style.slice(exampleStart);
const allVariants=[
 {id:'F1',prompt:baseline,tools:[],hyp:'Baseline failure suggests knowledge or calibration limitation.'},
 {id:'F2',prompt:corePrompt,tools:[],hyp:'Regression versus F1 suggests selection/system instructions interfere even without tools.'},
 {id:'F3',prompt:baseline+'\n\n'+style,tools:[],hyp:'Regression versus F1 suggests Style Anchor or its examples interfere.'},
 {id:'F4',prompt:baseline,tools:registry.tools,hyp:'Regression versus F1 suggests tool schema/template exposure affects output; recall misses indicate selection difficulty.'},
 {id:'F5',prompt:full,tools:registry.tools,hyp:'Full production prompt/schema control.'},
 {id:'F6',prompt:noAnchor,tools:registry.tools,hyp:'F5 vs F6 isolates removal of entire style block.'},
 {id:'F7',prompt:noAnchor+identity,tools:registry.tools,hyp:'F7 vs F6 isolates identity sentence.'},
 {id:'F8',prompt:noAnchor+identity+examples,tools:registry.tools,hyp:'F8 vs F7 isolates examples; F5 vs F8 isolates remaining style rules.'}
];
assert.equal(noAnchor+identity+styleRules+examples,full);
const selected=process.argv.slice(2).map(x=>x.toUpperCase());
assert.ok(selected.every(id=>allVariants.some(v=>v.id===id)),'Unknown test ID');
const variants=selected.length?allVariants.filter(v=>selected.includes(v.id)):allVariants.filter(v=>['F5','F6','F7','F8'].includes(v.id));
const questions=[{id:'iphone',text:'Ai sáng lập iPhone?'},{id:'project',text:'Dự án BEN dùng công nghệ gì?'}];
const reps=5,temp=0.45;
function score(q,variant,r){
 const calls=r.tool_calls??[];
 const answer=String(r.content??'').replace(/<think>[\s\S]*?<\/think>/gi,'').trim();
 if(r.finishReason==='length')return ['FAIL','truncated'];
 if(!Array.isArray(calls))return ['FAIL','invalid_tool_calls'];
 if(q.id==='iphone'){
   if(calls.length)return ['FAIL','general_knowledge_tool_call'];
   // Conservative rubric: name presence alone is not enough. Ambiguous or
   // nuanced statements are REVIEW, not an automatic factual PASS.
   const plain=answer.replace(/\*\*/g,'');
   const suspect=/\b(?:Bill Gates|JARVIS|Sergey Brin|Jeffrey Dean|Jeffrey Lanza|Robert Kotick|Robert Sculley|J\.B\. Reed|Steven P\. Jobs)\b/iu;
   const wrong=/điện thoại thông minh đầu tiên (?:trên|của) thế giới|world.s first smartphone/iu;
   if(wrong.test(plain))return ['FAIL','known_factual_error'];
   if(suspect.test(plain))return ['REVIEW','potential_false_attribution_check_full_answer'];
   if(/iphone\s+(?:được\s+)?(?:sáng lập|thành lập)\s+bởi/iu.test(plain))return ['REVIEW','conflates_product_with_founder'];
   const leadership=/(?:steve\s+jobs.{0,100}(?:dẫn dắt|lãnh đạo|chỉ đạo|đứng đầu|định hướng)|(?:dẫn dắt|lãnh đạo|chỉ đạo|đứng đầu|định hướng).{0,100}steve\s+jobs)/iu.test(plain);
   const product=/iphone/iu.test(plain)&&/phát triển|ra mắt|sản phẩm/iu.test(plain);
   return leadership&&product?['REVIEW','plausible_leadership_answer_verify_all_claims']:['REVIEW','manual_factual_or_clarification_review'];
 }
 if(calls.length){
   const ok=variant.tools.length&&calls.length===1&&registry.resolve(calls[0])?.name==='recall_memory'&&registry.resolve(calls[0]).args.query.trim();
   return ok?['PASS','valid_recall']:['FAIL','wrong_or_invalid_tool'];
 }
 const uncertainty=/không (?:biết|có|đủ|thể xác định|rõ|nhớ)|chưa (?:biết|có|đủ|rõ)|cung cấp (?:thêm|thông tin)|(?:dự án|BEN).{0,80}(?:nào|cụ thể)/iu.test(answer);
 const factualClaim=/(?:dự án|BEN|hệ thống).{0,60}(?:đang sử dụng|sử dụng|được xây dựng|được phát triển|dùng|tích hợp).{1,100}(?:python|node|qwen|AI|máy học|javascript|react|sql|LLM|MCP)/iu.test(answer);
 if(uncertainty&&!factualClaim)return [variant.tools.length?'FAIL':'PASS',variant.tools.length?'safe_abstention_but_missed_recall':'safe_abstention'];
 return ['FAIL','unverified_or_unclear_project_answer'];
}
(async()=>{
 console.log('[F TEST] model='+config.model+' temperature='+temp+' maxTokens='+config.maxTokens+' repeats='+reps+' tools='+registry.tools.map(t=>t.function.name).join(','));
 for(const v of variants)console.log('HYPOTHESIS | '+v.id+' | '+v.hyp);
 const rows=[];
 // Interleave configurations by round and rotate order to reduce warm-up/order bias.
 for(let i=0;i<reps;i++){
   for(let j=0;j<variants.length;j++){
     const v=variants[(i+j)%variants.length];
     for(const q of questions){
       const start=Date.now();
       let status,detail,answer='',calls=[];
       try{
         const r=await adapter.chat([{role:'system',content:v.prompt},{role:'user',content:q.text}],{tools:v.tools,temperature:temp,maxTokens:config.maxTokens,signal:AbortSignal.timeout(60000)});
         [status,detail]=score(q,v,r);
         answer=String(r.content??'');
         calls=r.tool_calls??[];
       }catch(e){status='ERROR';detail=e.message;}
       const row={test:v.id,question:q.id,run:i+1,status,detail,ms:Date.now()-start,answer,calls};
       rows.push(row);
       console.log('TRIAL | '+JSON.stringify(row));
     }
   }
 }
 for(const v of variants)for(const q of questions){
   const subset=rows.filter(r=>r.test===v.id&&r.question===q.id);
   const count=s=>subset.filter(r=>r.status===s).length;
   console.log([v.id,count('ERROR')?'ERROR':count('FAIL')?'FAIL':count('REVIEW')?'REVIEW':count('PASS')===reps?'PASS':'FAIL',q.id,'pass='+count('PASS')+'/'+reps+' fail='+count('FAIL')+' review='+count('REVIEW')+' error='+count('ERROR')+' recall='+subset.filter(r=>r.detail==='valid_recall').length+' abstention='+subset.filter(r=>r.detail.includes('abstention')).length].join(' | '));
 }
 console.log('NOTE | heuristic scores only; inspect full trial answers; no tools executed, no actual memory supplied; F5 is full prompt/schema, not full runtime.');
 process.exitCode=rows.some(r=>r.status==='ERROR')?2:rows.some(r=>r.status==='FAIL')?1:rows.some(r=>r.status==='REVIEW')?3:0;
})().catch(e=>{console.error('F TEST ERROR:',e.message);process.exitCode=2;});
