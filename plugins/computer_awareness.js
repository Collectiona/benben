'use strict';
// Phase 1: explicit, local, read-only Windows observation. No polling, screenshots,
// keyboard/mouse input, application-specific code, or user-supplied PowerShell.
const {execFile}=require('node:child_process');
const path=require('node:path');
const SCHEMA={type:'object',properties:{scope:{type:'string',enum:['foreground','windows']}},required:['scope'],additionalProperties:false};
const SCRIPT=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Diagnostics;
public static class BenWindowObserver {
  public class WindowRow {
    public string handle {get;set;}
    public int pid {get;set;}
    public string process {get;set;}
    public string title {get;set;}
  }
  public delegate bool Callback(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder s,int max);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  static WindowRow Read(IntPtr h) {
    if(h==IntPtr.Zero) return null;
    uint pid; GetWindowThreadProcessId(h,out pid);
    if(pid==0) return null;
    var title=new StringBuilder(301); GetWindowText(h,title,title.Capacity);
    string name="";
    try { using(var p=Process.GetProcessById((int)pid)) name=p.ProcessName; } catch {}
    return new WindowRow{handle=h.ToInt64().ToString("X"),pid=(int)pid,process=name,title=title.ToString()};
  }
  public static WindowRow Foreground() { return Read(GetForegroundWindow()); }
  public static WindowRow[] Windows() {
    var rows=new List<WindowRow>();
    EnumWindows(delegate(IntPtr h,IntPtr l) {
      if(IsWindowVisible(h)) {
        var row=Read(h);
        if(row!=null && row.title.Length>0) rows.Add(row);
      }
      return rows.Count<31;
    },IntPtr.Zero);
    return rows.ToArray();
  }
}
'@
`;
function match(input) {
 const t=String(input).normalize('NFC').trim().replace(/[.!?]+$/u,'').trim();
 // Explicit observation only. No mapping to specific applications.
 if(/^(?:(?:hãy|cho tôi biết|kiểm tra|xem)\s+)?(?:hiện tại\s+|bây giờ\s+)?(?:(?:tôi|ta|mình)\s+)?(?:đang\s+)?(?:dùng|sử dụng|ở|mở)\s+(?:ứng dụng|app|cửa sổ|chương trình)\s+(?:gì|nào)(?:\s+(?:vậy|thế|hiện tại))?$/iu.test(t)
 || /^(?:cho tôi biết\s+|kiểm tra\s+|xem\s+)?(?:ứng dụng|cửa sổ|chương trình)\s+(?:đang hoạt động|đang được dùng|hiện tại|đang được chọn|đang ở phía trước)(?:\s+(?:là gì|là ứng dụng gì|là cửa sổ nào))?$/iu.test(t)
 || /^(?:what (?:app|window|application) (?:is (?:active|in focus)|am i using)|which window is active)$/iu.test(t))return {scope:'foreground'};
 if(/^(?:(?:hãy|cho tôi biết|kiểm tra|xem)\s+)?(?:liệt kê|danh sách|có những)\s+(?:các\s+|những\s+)?(?:ứng dụng|app|cửa sổ|chương trình)(?:\s+(?:nào|gì))?\s+đang mở(?:\s+(?:nào|gì))?$/iu.test(t)
 || /^(?:máy tính\s+)?(?:đang mở|có)\s+(?:những\s+|các\s+)?(?:ứng dụng|app|cửa sổ|chương trình)\s+(?:nào|gì)(?:\s+đang mở)?$/iu.test(t)
 || /^(?:list (?:open|visible) windows|what (?:apps|windows) are open)$/iu.test(t))return {scope:'windows'};
 return null;
}
function parseSnapshot(raw,scope) {
 const parsed=JSON.parse(String(raw).replace(/^\uFEFF/,'').trim());
 if(!parsed||parsed.scope!==scope||!Array.isArray(parsed.windows)||parsed.windows.length>31)throw Error('Invalid Windows observation');
 const windows=parsed.windows.map(w=>{
   if(!w||!Number.isSafeInteger(w.pid)||w.pid<=0||typeof w.handle!=='string'||!/^[0-9A-F]+$/i.test(w.handle)||typeof w.process!=='string'||typeof w.title!=='string'||w.title.length>300)throw Error('Invalid window record');
   return {handle:w.handle,pid:w.pid,process:w.process.slice(0,100),title:w.title.replace(/[\r\n\u0000-\u001f]/g,' ').trim()};
 });
 if(scope==='foreground'&&windows.length>1)throw Error('Invalid foreground snapshot');
 return {scope,windows:windows.slice(0,30),truncated:windows.length>30};
}
function observe(scope,{signal,run=execFile,platform=process.platform}={}) {
 if(platform!=='win32')return Promise.reject(Error('Windows only'));
 if(!['foreground','windows'].includes(scope))return Promise.reject(Error('Invalid scope'));
 if(signal?.aborted)return Promise.reject(signal.reason||Error('Cancelled'));
 const suffix=scope==='foreground'
  ? "\n$r=@([BenWindowObserver]::Foreground() | Where-Object { $_ -ne $null });"
  : "\n$r=@([BenWindowObserver]::Windows());";
 const script=SCRIPT+suffix+"\n@{scope='"+scope+"';windows=$r}|ConvertTo-Json -Depth 4 -Compress";
 const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return new Promise((resolve,reject)=>{
  run(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,timeout:8000,maxBuffer:128*1024,encoding:'utf8',signal,shell:false},(error,stdout)=>{
      if(error)return reject(error);
      try{resolve(parseSnapshot(stdout,scope));}catch(e){reject(e);}
    });
 });
}
// Presentation only. Preserve raw window identities for later UI discovery.
function displayApps(windows) {
 const seen=new Set(), apps=[];
 for(const w of windows){
   const process=String(w.process||'').trim(), title=String(w.title||'').trim();
   // Only suppress known OS shell surfaces, not actual File Explorer windows.
   if(/^explorer$/i.test(process)&&/^Program Manager$/i.test(title))continue;
   // A host window with the same title as a real app is redundant.
   if(/^ApplicationFrameHost$/i.test(process)&&windows.some(other=>other!==w&&!/^ApplicationFrameHost$/i.test(other.process)&&other.title.toLowerCase()===title.toLowerCase()))continue;
   const label=/^ApplicationFrameHost$/i.test(process)?title:(process||title);
   if(!label)continue;
   const key=label.toLowerCase();
   if(seen.has(key))continue;
   seen.add(key);apps.push(label);
 }
 return apps;
}
function format(snapshot,{voice=false}={}) {
 const label=w=>[w.process||'Ứng dụng chưa xác định',w.title].filter(Boolean).join(' — ');
 if(snapshot.scope==='foreground')return snapshot.windows.length?'Cửa sổ đang hoạt động: '+label(snapshot.windows[0])+'.':'Tôi chưa xác định được cửa sổ đang hoạt động.';
 const apps=displayApps(snapshot.windows);
 if(!apps.length)return 'Tôi chưa tìm thấy cửa sổ ứng dụng có tiêu đề.';
 if(voice){
   const names=apps.slice(0,5);
   return 'Cậu chủ đang mở '+(snapshot.truncated?'ít nhất ':'')+apps.length+' nhóm ứng dụng: '+names.join(', ')+(apps.length>names.length?', và '+(apps.length-names.length)+' nhóm khác':'')+'.';
 }
 return 'Các ứng dụng có cửa sổ hiển thị:\n'+apps.map((name,i)=>(i+1)+'. '+name).join('\n')+(snapshot.truncated?'\nDanh sách nguồn giới hạn 30 cửa sổ.':'');
}
function register({ctx,addObservation}) {
 if(typeof addObservation!=='function')return;
 const reader=ctx.observeDesktop || (process.platform==='win32'&&process.env.JARVIS_COMPUTER_AWARENESS==='1' ? scope=>observe(scope,{signal:ctx.signal}):null);
 // Explicit observation requests must not fall through to model guesses
 // when the Windows feature is disabled in the running Core.
 if(!reader&&process.platform!=='win32')return;
 addObservation({name:'desktop_windows',schema:SCHEMA,match,intents:[
 {args:{scope:'foreground'},description:'Xác định ứng dụng hoặc cửa sổ đang được sử dụng ngay lúc này',examples:['Tôi đang dùng ứng dụng gì','Tôi đang dùng ứng dụng nào','Cửa sổ nào đang hoạt động','Hiện tại tôi đang ở ứng dụng nào','What app am I using']},
 {args:{scope:'windows'},description:'Liệt kê ứng dụng hoặc cửa sổ đang mở trên máy tính hiện tại',examples:['Liệt kê các cửa sổ đang mở','Máy tính đang mở những ứng dụng nào','Cho tôi biết các ứng dụng đang mở','What windows are open']}
 ],execute:async ({scope})=>reader?format(await reader(scope),{voice:ctx.voice===true}):'Computer Awareness chưa được bật trong Core đang chạy. Hãy khởi động lại Core với JARVIS_COMPUTER_AWARENESS=1.'});
}
module.exports=Object.assign(register,{match,observe,parseSnapshot,format,displayApps,SCHEMA});
