'use strict';
const fs=require('node:fs');
const path=require('node:path');
function key(s){return String(s).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/đ/g,'d').replace(/[^\p{L}\p{N}]/gu,'');}
function grams(s){const a=new Set();for(let i=0;i<s.length-1;i++)a.add(s.slice(i,i+2));return a;}
function distance(a,b){let row=Array.from({length:b.length+1},(_,i)=>i);for(let i=1;i<=a.length;i++){let next=[i];for(let j=1;j<=b.length;j++)next[j]=Math.min(next[j-1]+1,row[j]+1,row[j-1]+(a[i-1]===b[j-1]?0:1));row=next;}return row[b.length];}
function similarity(a,b){a=key(a);b=key(b);if(!a||!b)return 0;const edit=1-distance(a,b)/Math.max(a.length,b.length);let prefix=0;while(prefix<Math.min(a.length,b.length,4)&&a[prefix]===b[prefix])prefix++;return Math.min(1,edit+prefix*.08);}
function createCandidateIndex(words){
 const entries=new Map(), index=new Map();
 for(const word of words){const k=key(word);if(k.length<3||k.length>40||entries.has(k))continue;entries.set(k,word);for(const g of grams(k)){if(!index.has(g))index.set(g,[]);index.get(g).push(k);}}
 return {find(input,limit=8){const k=key(input);if(k.length<3||k.length>40)return [];const counts=new Map();for(const g of grams(k))for(const candidate of index.get(g)||[])if(Math.abs(candidate.length-k.length)<=Math.max(2,Math.floor(k.length*.4)))counts.set(candidate,(counts.get(candidate)||0)+1);
 return [...counts].sort((a,b)=>b[1]-a[1]).slice(0,300).map(([c])=>({text:entries.get(c),score:similarity(k,c)})).filter(x=>x.score>=.55).sort((a,b)=>b.score-a.score||a.text.localeCompare(b.text)).slice(0,limit);}};
}
let cached;
function localIndex(){
 if(cached)return cached;
 const file=path.join(__dirname,'..','resources','cmudict.dict');
 try{const words=fs.readFileSync(file,'utf8').split(/\r?\n/).filter(x=>x&&!x.startsWith(';;;')).map(x=>x.split(/\s+/)[0].replace(/\(\d+\)$/,''));cached=createCandidateIndex(words);}
 catch(error){if(error.code!=='ENOENT')throw error;cached=createCandidateIndex([]);}
 return cached;
}
function candidates(heard,proposed=[],learned=[]){
 const all=[...learned,...localIndex().find(heard).map(x=>x.text),...proposed];
 const unique=new Map();
 for(const text of all){if(typeof text!=='string'||text.length>80||/[\r\n?]/u.test(text))continue;const score=similarity(heard,text);if(score<.55)continue;const k=text.toLowerCase();if(!unique.has(k))unique.set(k,{text,score});}
 return [...unique.values()].sort((a,b)=>b.score-a.score).slice(0,8);
}
module.exports={createCandidateIndex,similarity,candidates};
