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
const HISTORY_STOPWORDS=new Set('a an the and or but if to of in on at for from with about as is are was were be do did have has it its i me my we us our you your he she they them this that these those what which when where why how can could would should will please okay ok good better best nice great fine well bad day toi minh cau chu ban anh chi em la gi sao khong co nen khi thi tren duoi vao ra mot cac nhung da dang hoi hom nay roi ve o hay voi va duoc'.split(' '));
function historyTerms(value){
    return new Set(String(value||'').normalize('NFD').replace(/\p{M}/gu,'').replace(/đ/gi,'d').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)?.filter(term=>!HISTORY_STOPWORDS.has(term))||[]);
}
function hasHistoryReference(value){
    const text=String(value||'').normalize('NFD').replace(/\p{M}/gu,'').replace(/đ/gi,'d').toLowerCase();
    return /\b(?:it|this|that|these|those|they|them|then|same|again|there|what about|continue|more|too|also|summari[sz]e|recap|what did we (?:just|recently) discuss|what have we talked about)\b|\b(?:tom tat|tong ket|nhac lai|chung ta vua (?:noi|trao doi)|vay|kia|con|tiep|them|luc nay|vua roi|nhu vay|nhu the|no\s+(?:la|dang|do|kia)|(?:cai|dieu|viec|chuyen)\s+(?:nay|do|kia)|the\s+(?:sao|thi|nao|con))\b|\b(?:yes|yeah|yep|no|nope|okay|ok|sure|thanks|thank you|cam on|dung roi|duoc roi|vang|da)\b/iu.test(text);
}
function relevantHistory(history,query,options={}){
    const recent=recentHistory(history,options);
    if(!recent.length)return [];
    if(hasHistoryReference(query))return recent.slice(-4);
    const queryTerms=historyTerms(query);
    if(!queryTerms.size)return [];
    const selected=[];
    for(let i=0;i+1<recent.length;i+=2){
        const user=recent[i],assistant=recent[i+1];
        if(user.role!=='user'||assistant.role!=='assistant')continue;
        const turnTerms=historyTerms(user.content+' '+assistant.content);
        if([...queryTerms].some(term=>turnTerms.has(term)))selected.push(user,assistant);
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
module.exports={recentHistory,relevantHistory,boundedEvidence,estimateTokens};
