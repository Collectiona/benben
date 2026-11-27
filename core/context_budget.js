'use strict';
// Character budgets are conservative heuristics, not tokenizer-exact limits.
function recentHistory(history, {maxChars=6000,maxTurns=6}={}) {
    const valid=history.filter(m=>m && ['user','assistant'].includes(m.role) && typeof m.content==='string');
    const selected=[]; let used=0;
    let end=valid.length-1;
    if(valid[end]?.role==='user') {
        if(valid[end].content.length>maxChars || maxTurns<1) return [];
        selected.push(valid[end]); used=valid[end].content.length; end--;
    }
    for(let i=end;i>=1 && selected.length+2<=maxTurns*2;i-=2) {
        const user=valid[i-1], assistant=valid[i];
        if(user.role!=='user'||assistant.role!=='assistant') break;
        const size=user.content.length+assistant.content.length;
        if(used+size>maxChars) break;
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
module.exports={recentHistory,boundedEvidence};
