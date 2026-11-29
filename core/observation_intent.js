'use strict';
// Generic local fuzzy candidate retrieval over plugin-declared intent examples.
// This is a shortlist, never permission to execute a mutation.
function normalize(s){return String(s).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/đ/g,'d').replace(/[^\p{L}\p{N}]+/gu,' ').trim();}
function distance(a,b){let row=Array.from({length:b.length+1},(_,i)=>i);for(let i=1;i<=a.length;i++){const next=[i];for(let j=1;j<=b.length;j++)next[j]=Math.min(next[j-1]+1,row[j]+1,row[j-1]+(a[i-1]===b[j-1]?0:1));row=next;}return row[b.length];}
function score(a,b){a=normalize(a);b=normalize(b);if(!a||!b)return 0;const edit=1-distance(a,b)/Math.max(a.length,b.length);const aw=new Set(a.split(' ')),bw=new Set(b.split(' '));const common=[...aw].filter(w=>bw.has(w)).length;return .8*edit+.2*(2*common/(aw.size+bw.size));}
function shortlist(input,descriptors,history=[]){
 if(typeof input!=='string'||input.length>250)return [];
 const rows=[];
 for(const d of descriptors)for(const intent of d.intents||[]){
   const current=Math.max(0,...intent.examples.map(e=>score(input,e)));
   // History supplies a small tie-breaker only; never opens a route by itself.
   const last=history.filter(m=>m.role==='user').at(-1)?.content||'';
   const prior=Math.max(0,...intent.examples.map(e=>score(last,e)));
   if(current>=.54)rows.push({name:d.name,args:intent.args,description:intent.description,score:current+Math.min(.03,prior*.03)});
 }
 return rows.sort((a,b)=>b.score-a.score).slice(0,4);
}
module.exports={normalize,score,shortlist};
