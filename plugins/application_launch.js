'use strict';

const crypto=require('node:crypto');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {similarity}=require('../core/speech_candidates');
const run=promisify(execFile);
const APP_ID=/^[A-Za-z0-9._!{}:\\ -]{1,256}$/u;
const REF=/^[a-f0-9]{24}$/u;
const TTL_MS=120000;

function decodeInventory(stdout){
 let parsed;
 try{parsed=JSON.parse(String(stdout||'').replace(/^\uFEFF/u,'').trim());}catch{throw Error('Windows application inventory returned invalid JSON.');}
 const rows=Array.isArray(parsed)?parsed:[parsed];
 if(rows.length>200)throw Error('Windows application inventory exceeded its bound.');
 return rows.map(row=>({name:String(row?.name??row?.Name??'').replace(/[\r\n\u0000-\u001f]/gu,' ').trim().slice(0,120),appId:String(row?.appId??row?.AppID??'').trim()}))
  .filter(row=>row.name&&row.appId&&APP_ID.test(row.appId));
}

async function listWindowsApps({signal,exec=run,systemRoot=process.env.SystemRoot||'C:\\Windows'}={}){
 const script=String.raw`$ErrorActionPreference='Stop';[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);$rows=@(Get-StartApps | Select-Object -First 200 @{n='name';e={[string]$_.Name}},@{n='appId';e={[string]$_.AppID}});ConvertTo-Json -InputObject $rows -Depth 3 -Compress`;
 const encoded=Buffer.from(script,'utf16le').toString('base64');
 const powershell=path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const {stdout}=await exec(powershell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{windowsHide:true,timeout:6000,maxBuffer:128*1024,encoding:'utf8',shell:false,signal});
 return decodeInventory(stdout);
}

async function launchWindowsApp(appId,{signal,exec=run,systemRoot=process.env.SystemRoot||'C:\\Windows'}={}){
 if(!APP_ID.test(appId))throw Error('The Windows application identifier failed validation.');
 const explorer=path.join(systemRoot,'explorer.exe');
 await exec(explorer,[`shell:AppsFolder\\${appId}`],{windowsHide:false,timeout:5000,maxBuffer:4096,shell:false,signal});
}

function scoreName(query,name){
 const words=String(name).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
 return Math.max(similarity(query,name),...words.map(word=>similarity(query,word)));
}

function register({ctx,add,definition}){
 if(ctx.wantsComputer!==true||process.platform!=='win32')return;
 const discover=ctx.listApplications||(()=>listWindowsApps({signal:ctx.signal}));
 const launch=ctx.launchApplication||((appId,options)=>launchWindowsApp(appId,options));
 const inventory=new Map();
 let expires=0;
 const string={type:'string'};
 add(definition('application_find','Tìm ứng dụng đã đăng ký trong Windows Start Apps theo tên gần đúng. Trả về tên quan sát được và appRef tạm; không khởi chạy ứng dụng.',{query:string}),async({query})=>{
  if(typeof query!=='string'||!query.trim())throw Error('A non-empty application name is required.');
  const rows=await discover({signal:ctx.signal});
  inventory.clear();expires=Date.now()+TTL_MS;
  const unique=new Map();
  for(const row of rows){const key=row.appId.toLocaleLowerCase('en-US');if(!unique.has(key))unique.set(key,row);}
  const matches=[...unique.values()].map(row=>({row,score:scoreName(query,row.name)})).sort((a,b)=>b.score-a.score||a.row.name.localeCompare(b.row.name));
  const selected=matches.filter(item=>item.score>=0.45).slice(0,5).map(({row,score})=>{
   const appRef=crypto.randomBytes(12).toString('hex');inventory.set(appRef,row);return {appRef,name:row.name,match:Math.round(score*100)/100};
  });
  return {matches:selected,inventoryCount:unique.size,expiresInSeconds:120};
 },{readOnly:true,category:'computer'});
 add(definition('application_launch','Đề xuất khởi chạy đúng một ứng dụng đã xuất hiện trong kết quả application_find gần nhất. BEN chỉ hiển thị preview; Windows không được gọi trước khi Owner xác nhận chính xác.',{appRef:string}),async({appRef})=>{
  if(typeof ctx.prepareAction!=='function')throw Error('Application launch confirmation is not configured.');
  if(Date.now()>=expires)throw Object.assign(Error('The application reference expired; search the Windows app catalog again.'),{code:'APP_REF_EXPIRED'});
  const app=inventory.get(appRef);
  if(!REF.test(appRef)||!app)throw Object.assign(Error('The application reference was not found in the latest Windows app search.'),{code:'APP_REF_UNKNOWN'});
  const preview={application:app.name,operation:'launch'};
  return ctx.prepareAction({tool:'application_launch',args:preview,execute:async({signal})=>{
   if(signal?.aborted)throw signal.reason||Object.assign(new Error('Cancelled'),{name:'AbortError'});
   await launch(app.appId,{signal});
   return `Windows đã nhận yêu cầu khởi chạy “${app.name}”. Trạng thái sẵn sàng của ứng dụng chưa được xác minh.`;
  }});
 },{readOnly:false,category:'computer'});
}

module.exports=Object.assign(register,{decodeInventory,listWindowsApps,launchWindowsApp,scoreName,APP_ID,REF,TTL_MS});
