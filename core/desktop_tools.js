'use strict';
const apps = ['notepad','calculator','paint','file explorer','task manager'];
const defs = [
 ['open_app','Mở ứng dụng được phép; không dùng để mở ghi chú.',{app:{type:'string',enum:apps}},['app']],
 ['open_note','Mở ghi chú mới nhất đã lưu.',{},[]],
 ['create_note','Lưu ghi chú khi người dùng yêu cầu rõ ràng. Giữ nguyên nội dung.',{text:{type:'string'}},['text']],
 ['copy_text','Sao chép văn bản được yêu cầu, không tự thêm nội dung.',{text:{type:'string'}},['text']]
];
const tools = defs.map(([name,description,properties,required])=>({type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}}));
async function classify(command,ctx){
 const result=await ctx.chat([{role:'system',content:'Chọn tối đa một công cụ desktop khi người dùng yêu cầu thao tác rõ ràng. Có thể sửa lỗi nhận diện giọng nói nếu ý định rõ. Không gọi tool cho câu hỏi, phủ định, giả định, hội thoại hoặc câu mơ hồ. Không tự điền nội dung ghi chú/clipboard. Mở ghi chú khác với mở Notepad. Nếu không chắc, không gọi tool.'},{role:'user',content:command}],{tools,maxTokens:180,signal:ctx.signal});
 const calls=result.tool_calls;
 if(!Array.isArray(calls)||calls.length!==1)return null;
 return validateCall(calls[0]);
}
function validateCall(call){
 const f=call?.function;
 const def=defs.find(d=>d[0]===f?.name);
 if(!def)return null;
 let args;try{args=JSON.parse(f.arguments);}catch{return null;}
 if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(def[2],k))||def[3].some(k=>typeof args[k]!=='string'))return null;
 if(f.name==='open_app'&&!apps.includes(args.app))return {type:'denied'};
 if(['create_note','copy_text'].includes(f.name)&&(!args.text.trim()||args.text.length>4000))return null;
 return {type:f.name,...args};
}
module.exports={classify,tools,validateCall};
