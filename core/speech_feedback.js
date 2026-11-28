'use strict';
// A single short-lived clarification for the local voice conversation.
// Candidate generation is delegated to the existing model in its normal tool-selection turn.
function createSpeechFeedback({clock=Date.now,ttl=60000}={}) {
    let pending=null;
    const clean=s=>String(s).normalize('NFC').trim();
    function offer(command,{heard,choices}){
        pending=null;
        if(typeof heard!=='string'||!Array.isArray(choices)) return 'Tôi chưa xác định được từ cần sửa. Cậu chủ nói lại nhé.';
        heard=clean(heard);
        const source=command.normalize('NFC');
        const at=source.toLocaleLowerCase('vi').indexOf(heard.toLocaleLowerCase('vi'));
        const before=source.slice(0,at),after=source.slice(at+heard.length);
        if(!heard||heard.length>120||at<0||/[\p{L}\p{N}]$/u.test(before)||/^[\p{L}\p{N}]/u.test(after)||after.toLowerCase().includes(heard.toLowerCase())) return 'Tôi chưa xác định được từ cần sửa. Cậu chủ nói lại nhé.';
        const options=[...new Set(choices.filter(x=>typeof x==='string').map(clean).filter(x=>x&&x.length<=120&&!/[\r\n\u0000-\u001f]/u.test(x)&&/[\p{L}\p{N}]/u.test(x)))].slice(0,3);
        if(options.length<2) return 'Tôi chưa có đủ lựa chọn đáng tin cậy. Cậu chủ nói lại từ đó nhé.';
        pending={heard:source.slice(at,at+heard.length),before,after,options,expires:clock()+ttl};
        return 'Ý cậu chủ là '+options.slice(0,-1).join(', ')+' hay '+options.at(-1)+' ạ?';
    }
    function take(input,voice){
        if(!pending)return null;
        const p=pending;
        if(clock()>=p.expires){pending=null;return null;}
        const t=clean(input).toLowerCase().replace(/[.!?]+$/u,'').trim();
        // Explicit selection syntax is a UI protocol, not a vocabulary mapping.
        const m=/^(?:chọn\s+)?(?:cái\s+|số\s+|mục\s+|phương án\s+)?(1|2|3|đầu tiên|thứ nhất|thứ hai|thứ ba|một|hai|ba)(?:\s+ấy|\s+đi)?$/u.exec(t);
        const reject=/^(?:không có đáp án đúng|không cái nào|bỏ qua|hủy)$/u.test(t);
        if(!voice&&!/^chọn\s+/u.test(t)&&!reject){pending=null;return null;}
        if(reject){pending=null;return {reply:'Đã bỏ qua. Tôi chưa lưu từ nào.'};}
        if(!m){
            const named=voice?p.options.filter(x=>clean(x).toLowerCase()===t):[];
            pending=null;
            if(named.length===1)return {command:p.before+named[0]+p.after,record:{heard:p.heard,correct:named[0],confirmed:true}};
            return null;
        }
        const numbers={'đầu tiên':1,'thứ nhất':1,'thứ hai':2,'thứ ba':3,'một':1,'hai':2,'ba':3};
        const n=numbers[m[1]]||Number(m[1]);
        if(!p.options[n-1])return {reply:'Lựa chọn không hợp lệ. Cậu chủ chọn lại nhé.'};
        pending=null;
        const correct=p.options[n-1];
        return {command:p.before+correct+p.after,record:{heard:p.heard,correct,confirmed:true}};
    }
    return {offer,take,clear:()=>{pending=null;}};
}
module.exports={createSpeechFeedback};
