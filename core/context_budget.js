'use strict';
// Conservative token estimate; model tokenizer may differ. No extra inference.
function estimateTokens(text) {
    const s=String(text||'');
    return Math.ceil(Buffer.byteLength(s,'utf8')/3)+4;
}
function recentHistory(history, {maxChars,maxTokens=1800,maxTurns=6}={}) {
    const sizeOf=m=>maxChars===undefined?estimateTokens(m.content):m.content.length;
    const budget=maxChars===undefined?maxTokens:maxChars;
    const valid=history.filter(m=>m && ['user','assistant'].includes(m.role) && typeof m.content==='string');
    const selected=[]; let used=0;
    let end=valid.length-1;
    if(valid[end]?.role==='user') {
        if(sizeOf(valid[end])>budget || maxTurns<1) return [];
        selected.push(valid[end]); used=sizeOf(valid[end]); end--;
    }
    for(let i=end;i>=1 && selected.length+2<=maxTurns*2;i-=2) {
        const user=valid[i-1], assistant=valid[i];
        if(user.role!=='user'||assistant.role!=='assistant') break;
        const size=sizeOf(user)+sizeOf(assistant);
        if(used+size>budget) break;
        selected.unshift(user,assistant); used+=size;
    }
    return selected;
}
function boundedEvidence(hits,maxChars=6000) {
    const result=[]; let used=0;
    for(const hit of hits) {
        const size=hit.text.length+String(hit.file).length+64;
        if(used+size>maxChars) continue;
        result.push(hit); used+=size;
    }
    return result;
}
module.exports={recentHistory,boundedEvidence,estimateTokens};
