'use strict';
// Read-only local audit. Does not call the model, embeddings, or write any file.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createConfig}=require('../config/runtime');
const root=createConfig(path.resolve(__dirname,'..')).projectDir;
const files=['profile.md','preferences.md','projects.md','goals.md','conversation_log.md'];
const entries=[],issues=[],missing=[],unreadable=[];
const hash=s=>crypto.createHash('sha1').update(s).digest('hex');
const normalize=s=>String(s).normalize('NFC').toLocaleLowerCase('vi').replace(/[^\p{L}\p{N}]+/gu,'');
function read(rel,optional=false){
 try{return fs.readFileSync(path.join(root,rel),'utf8');}
 catch(e){if(e.code==='ENOENT'){if(!optional)missing.push(rel);}else unreadable.push(rel+':'+e.code);return null;}
}
for(const file of files){
 const body=read('memory/'+file);
 if(body===null)continue;
 const lines=body.split(/\r?\n/);
 for(let i=0;i<lines.length;i++){
  const m=lines[i].match(/^\s*-\s+(.+?)\s*$/);
  if(m)entries.push({file,line:i+1,text:m[1]});
 }
 console.log('STORE | '+file+' | entries='+entries.filter(e=>e.file===file).length);
}
const history=[];
const raw=read('data/conversation_history.json',true);
if(raw!==null){try{const h=JSON.parse(raw);if(!Array.isArray(h))throw Error('not array');history.push(...h);}catch{unreadable.push('data/conversation_history.json:invalid');}}
let archives=0;
for(const file of ['data/conversation_archive.jsonl','data/conversation_archive.jsonl.1']){
 const body=read(file,true);if(body===null)continue;archives++;
 for(const line of body.split(/\r?\n/).filter(Boolean)){try{const row=JSON.parse(line);if(!Array.isArray(row.messages))throw Error();history.push(...row.messages);}catch{unreadable.push(file+':invalid record');}}
}
const turns=history.filter(m=>m&&['user','assistant'].includes(m.role)&&typeof m.content==='string').map(m=>({role:m.role,text:normalize(m.content)})).filter(m=>m.text.length>=12);
const seen=new Map();
for(const e of entries){
 const n=normalize(e.text),loc=e.file+':'+e.line;
 if(seen.has(n))issues.push({kind:'duplicate_fact',source:loc,other:seen.get(n)});
 else seen.set(n,loc);
 for(const t of turns){
  if(t.text===n)issues.push({kind:t.role==='assistant'?'exact_assistant_turn':'exact_user_turn_review',source:loc});
  else if(t.role==='assistant'&&Math.min(t.text.length,n.length)>=60&&(t.text.includes(n)||n.includes(t.text)))issues.push({kind:'assistant_overlap_review',source:loc});
 }
 if(/^(?:user|assistant|cậu chủ|ben|jarvis)\s*:/iu.test(e.text))issues.push({kind:'role_prefix_review',source:loc});
}
const cacheRaw=read('memory/.embeddings.json',true);
let cache='absent';
if(cacheRaw!==null){
 try{
  const parsed=JSON.parse(cacheRaw);if(!parsed.vectors||typeof parsed.vectors!=='object'||Array.isArray(parsed.vectors))throw Error('invalid vectors');
  const keys=Object.keys(parsed.vectors),live=new Set(entries.map(e=>hash(e.text)));
  cache={vectors:keys.length,matchingFacts:keys.filter(k=>live.has(k)).length,unmatched:keys.filter(k=>!live.has(k)).length};
  // Unmatched keys can be stale after editing; not proof of raw-history embedding.
 }catch{unreadable.push('memory/.embeddings.json:invalid');}
}
const unique=[...new Map(issues.map(i=>[JSON.stringify(i),i])).values()];
for(const issue of unique)console.log('REVIEW | '+JSON.stringify(issue));
console.log('AUDIT | '+JSON.stringify({entries:entries.length,historyMessages:turns.length,archives,cache,missing,unreadable,reviewFlags:unique.length}));
const status=missing.length||unreadable.length?'INCOMPLETE':unique.length?'REVIEW':'NO_MATCH_FOUND';
console.log('MEMORY AUDIT | '+status+' | no raw content printed; exact/substring checks against available retained history only; not proof of historical provenance');
process.exitCode=status==='INCOMPLETE'?2:status==='REVIEW'?3:0;
