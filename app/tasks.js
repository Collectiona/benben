'use strict';
const form=document.getElementById('taskForm');
const input=document.getElementById('taskInput');
const statusNode=document.getElementById('status');
const list=document.getElementById('tasks');
const views=new Map();
let polling=false;

function statusText(task){
 const labels={queued:'Đang chờ',running:'Đang chạy · ưu tiên thấp',completed:'Đã có phản hồi kèm nguồn web đọc được',unverified:'Có phản hồi nhưng chưa đủ nguồn để xác nhận',failed:'Tác vụ lỗi',cancelled:'Đã hủy'};
 return `${labels[task.state]||task.state} · số lần chạy ${task.attempts}`;
}
function viewFor(task){
 let view=views.get(task.id);
 if(view)return view;
 const card=document.createElement('article');card.className='card';
 const title=document.createElement('strong');const state=document.createElement('p');const body=document.createElement('p');const sources=document.createElement('p');const controls=document.createElement('div');
 card.append(title,state,body,sources,controls);list.prepend(card);
 view={card,title,state,body,sources,controls};views.set(task.id,view);return view;
}
function render(task){
 const view=viewFor(task);
 view.title.textContent=task.input;
 view.state.textContent=`${statusText(task)} · ${task.id}`;
 view.body.textContent=task.result||task.error||'';
 view.sources.replaceChildren();
 for(const source of task.sources||[]){
  const line=document.createElement('span');line.textContent=`${source.title}: ${source.url}\n`;view.sources.append(line);
 }
 view.controls.replaceChildren();
 if(task.state==='queued'||task.state==='running'){
  const cancel=document.createElement('button');cancel.className='secondary';cancel.textContent='Hủy';cancel.addEventListener('click',()=>mutate(task.id,'cancel'));view.controls.append(cancel);
 }else{
  const remove=document.createElement('button');remove.className='secondary';remove.textContent='Xóa bản ghi tác vụ';remove.addEventListener('click',()=>mutate(task.id,'remove'));view.controls.append(remove);
 }
}
async function mutate(id,action){
 try{const response=await fetch(`/api/tasks/${encodeURIComponent(id)}/${action}`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});const data=await response.json();if(!response.ok)throw Error(data.error||`HTTP ${response.status}`);await poll();}
 catch(error){statusNode.textContent=error.message;}
}
async function poll(){
 if(polling)return;polling=true;
 try{const response=await fetch('/api/tasks');if(!response.ok)throw Error(`HTTP ${response.status}`);const data=await response.json();for(const task of data.tasks||[])render(task);statusNode.textContent=`${(data.tasks||[]).length} tác vụ đã lưu trên máy này.`;}
 catch(error){statusNode.textContent=`Không tải được tác vụ: ${error.message}`;}
 finally{polling=false;}
}
form.addEventListener('submit',async event=>{
 event.preventDefault();const message=input.value.trim();if(!message)return;
 try{const response=await fetch('/api/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message})});const data=await response.json();if(!response.ok)throw Error(data.error||`HTTP ${response.status}`);input.value='';render(data.task);statusNode.textContent='Đã lưu tác vụ nền.';await poll();}
 catch(error){statusNode.textContent=error.message;}
});
void poll();setInterval(poll,2500);
