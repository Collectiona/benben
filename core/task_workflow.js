'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const PREFIX=/^(?:tác vụ|task)\s*:\s*/iu;
const APPROVE=/^(?:xác nhận tác vụ|confirm task)\s+([a-f0-9]{16})$/iu;
const CANCEL=/^(?:hủy tác vụ|cancel task)$/iu;
const isTaskCommand=s=>PREFIX.test(s)||APPROVE.test(s)||CANCEL.test(s);
const MAX_BYTES=20000;
const filename=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.(?:txt|md)$/i;
function validReadPath(value){
 if(typeof value!=='string'||value.length>240||!value.trim())return false;
 return value.split(/[\\/]/u).every(part=>part&&part!=='.'&&part!=='..'&&!/[<>:"|?*\x00-\x1f]/u.test(part)&&!/[. ]$/u.test(part)&&!/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
}
function validatePlan(plan){
 if(!Array.isArray(plan)||plan.length<2||plan.length>4)throw Error('Cần 2–4 bước.');
 const names=new Set(); let writes=0;
 const result=plan.map((s,i)=>{
  if(!s||typeof s!=='object'||Array.isArray(s))throw Error('Bước không hợp lệ.');
  if(!writes&&s.op==='read'&&Object.keys(s).length===2&&validReadPath(s.path))return {op:'read',path:s.path};
  if(s.op!=='create'||Object.keys(s).length!==3||typeof s.name!=='string'||!filename.test(s.name)||/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\./i.test(s.name)||names.has(s.name.toLowerCase()))throw Error('Đầu ra phải là file TXT/MD mới, tên đơn giản và không trùng.');
  names.add(s.name.toLowerCase()); writes++;
  if(Object.hasOwn(s,'from')&&Number.isInteger(s.from)&&s.from>=1&&s.from<=i&&plan[s.from-1]?.op==='read')return {op:'create',name:s.name,from:s.from};
  if(Object.hasOwn(s,'text')&&typeof s.text==='string'&&s.text.trim()&&Buffer.byteLength(s.text)<=MAX_BYTES)return {op:'create',name:s.name,text:s.text};
  throw Error('Nội dung ghi không hợp lệ hoặc tham chiếu bước đọc chưa tồn tại.');
 });
 if(!writes||!result.some(s=>s.op==='read'))throw Error('Tác vụ cần ít nhất một bước đọc và một bước tạo file.');
 return result;
}
async function outputDir(root){
 const real=await fs.realpath(root);const dir=path.join(real,'task_outputs');
 await fs.mkdir(dir,{recursive:true});const stat=await fs.lstat(dir);
 if(!stat.isDirectory()||stat.isSymbolicLink()||path.relative(dir,await fs.realpath(dir))!=='')throw Error('Thư mục đầu ra không hợp lệ.');
 return dir;
}
async function createVerified(root,name,text){
 if(typeof name!=='string'||!filename.test(name)||/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\./i.test(name)||typeof text!=='string'||Buffer.byteLength(text)>MAX_BYTES)throw Error('Đầu ra không hợp lệ.');
 const dir=await outputDir(root);const target=path.join(dir,name);
 // Exclusive create: existing files are never overwritten. No model-selected directory.
 const file=await fs.open(target,'wx');
 try{await file.writeFile(text,'utf8');await file.sync();}finally{await file.close();}
 if(await fs.readFile(target,'utf8')!==text)throw Error('Không xác minh được nội dung đầu ra.');
 return 'task_outputs/'+name;
}
function createTaskWorkflow({clock=Date.now,token=()=>crypto.randomBytes(8).toString('hex')}={}){
 let pending=null;let busy=false;
 return {clear(){pending=null;},async handle(command,ctx){
  if(CANCEL.test(command)){pending=null;return 'Đã hủy kế hoạch chờ xác nhận.';}
  if(ctx.voice)return 'Tác vụ ghi cần xem trước và xác nhận trong cửa sổ Chat.';
  const approval=APPROVE.exec(command);
  if(approval){
   if(busy||!pending||pending.id!==approval[1].toLowerCase()||clock()>=pending.expires){pending=null;return 'Không có kế hoạch hợp lệ đang chờ xác nhận.';}
   const plan=pending.plan;pending=null;busy=true;
   const results=new Map();const done=[];let attempted=null;
   try{
    if(ctx.preflight)await ctx.preflight(plan);
    for(let i=0;i<plan.length;i++){
     ctx.checkAbort(ctx.signal);const step=plan[i];attempted=i+1;
     if(step.op==='read'){
      const text=await ctx.read(step.path);
      if(typeof text!=='string'||Buffer.byteLength(text)>MAX_BYTES)throw Error('Kết quả đọc không hợp lệ hoặc quá lớn.');
      results.set(i+1,text);done.push(`${i+1}. Đã đọc ${step.path}`);
     }else{
      const text=step.from?results.get(step.from):step.text;
      if(typeof text!=='string')throw Error('Thiếu kết quả bước đọc.');
      const target=await ctx.create(step.name,text);done.push(`${i+1}. Đã tạo và xác minh ${target}`);
     }
     console.log('[TASK STEP]',i+1,step.op,'verified');attempted=null;
    }
    return 'Tác vụ hoàn tất '+done.length+'/'+plan.length+' bước:\n'+done.join('\n');
   }catch(e){console.log('[TASK STEP] stopped; verified',done.length,'of',plan.length);return 'Tác vụ dừng: '+done.length+'/'+plan.length+' bước đã xác nhận. '+(attempted?'Bước '+attempted+' chưa xác nhận.'+(plan[attempted-1].op==='create'?' Có thể đã tạo dữ liệu một phần. ':' '):'')+String(e.message||e)+'\n'+done.join('\n');}
   finally{busy=false;}
  }
  if(!PREFIX.test(command)||busy)return 'Chưa thể lập kế hoạch tác vụ.';
  pending=null;
  const request=command.replace(PREFIX,'').trim();
  if(!request)return 'Thiếu yêu cầu tác vụ.';
  try{
   ctx.checkAbort(ctx.signal);
   let raw=request;
   if(!request.startsWith('[')){
    const reply=await ctx.chat([{role:'system',content:'Lập kế hoạch JSON array 2–4 bước, không thực thi. Chỉ hỗ trợ đọc file văn bản dự án và tạo file TXT/MD mới trong task_outputs. Mỗi bước chính xác một trong {"op":"read","path":"file.txt"}, {"op":"create","name":"output.txt","from":1} (chép nguyên kết quả bước đọc số 1), {"op":"create","name":"output.txt","text":"nội dung nguyên văn"}. Có ít nhất một bước đọc và một bước tạo; mọi bước đọc trước mọi bước tạo. Không suy đoán đường dẫn hoặc nội dung; nếu không đủ dữ liệu trả []. Không tóm tắt nội dung file chưa đọc. Chỉ JSON, không markdown.'},{role:'user',content:request}],{tools:[],maxTokens:700,signal:ctx.signal});
    if(reply?.finishReason==='length'||reply?.tool_calls?.length)throw Error('Model chưa tạo được kế hoạch hoàn chỉnh.');
    raw=String(reply?.content||'').trim().replace(/^```(?:json)?\s*|\s*```$/g,'');
   }
   const plan=validatePlan(JSON.parse(raw));ctx.checkAbort(ctx.signal);
   const id=token();pending={id,plan,expires:clock()+300000};
   return 'Kế hoạch chưa thực hiện (hết hạn sau 5 phút):\n'+plan.map((s,i)=>`${i+1}. ${s.op==='read'?'Đọc '+JSON.stringify(s.path):'Tạo task_outputs/'+s.name+'; '+(s.from?'chép nguyên kết quả bước '+s.from:'nội dung '+JSON.stringify(s.text))}`).join('\n')+'\nXác nhận tác vụ '+id+'\nHoặc: Hủy tác vụ';
  }catch(e){return 'Chưa thực hiện tác vụ: '+String(e.message||e);}
 }};
}
async function readBoundedText(target){
 if(!(await fs.stat(target)).isFile())throw Error('File đọc không hợp lệ.');
 const file=await fs.open(target,'r');
 try{
  const stat=await file.stat();
  if(!stat.isFile()||stat.size>MAX_BYTES)throw Error('File đọc không hợp lệ hoặc quá lớn.');
  const buffer=Buffer.alloc(MAX_BYTES+1);let offset=0;
  while(offset<buffer.length){
   const {bytesRead}=await file.read(buffer,offset,buffer.length-offset,null);
   if(!bytesRead)break;
   offset+=bytesRead;
  }
  if(offset>MAX_BYTES)throw Error('File đọc quá lớn.');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,offset));
 }finally{await file.close();}
}
async function preflightOutputs(root,plan){
 const real=await fs.realpath(root);const dir=path.join(real,'task_outputs');
 let stat;try{stat=await fs.lstat(dir);}catch(e){if(e.code==='ENOENT')return;throw e;}
 if(!stat.isDirectory()||stat.isSymbolicLink()||path.relative(dir,await fs.realpath(dir))!=='')throw Error('Thư mục đầu ra không hợp lệ.');
 const existing=new Set((await fs.readdir(dir)).map(n=>n.toLowerCase()));
 for(const s of plan)if(s.op==='create'&&existing.has(s.name.toLowerCase()))throw Error('File đầu ra đã tồn tại: '+s.name);
}
module.exports={createTaskWorkflow,validatePlan,createVerified,isTaskCommand,preflightOutputs,readBoundedText};
