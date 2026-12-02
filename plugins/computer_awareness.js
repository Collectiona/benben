'use strict';
// Phase 1: explicit, local, read-only Windows observation. No polling, screenshots,
// keyboard/mouse input, application-specific code, or user-supplied PowerShell.
const {execFile}=require('node:child_process');
const path=require('node:path');
const os=require('node:os');
const {promisify}=require('node:util');
const SCHEMA={type:'object',properties:{scope:{type:'string',enum:['foreground','windows','controls']}},required:['scope'],additionalProperties:false};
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
  static WindowRow Read(IntPtr h, int[] allowedPids) {
    if(h==IntPtr.Zero) return null;
    uint pid; GetWindowThreadProcessId(h,out pid);
    if(pid==0) return null;
    if(allowedPids!=null && Array.IndexOf(allowedPids,(int)pid)<0) return null;
    var title=new StringBuilder(301); GetWindowText(h,title,title.Capacity);
    string name="";
    try { using(var p=Process.GetProcessById((int)pid)) name=p.ProcessName; } catch {}
    return new WindowRow{handle=h.ToInt64().ToString("X"),pid=(int)pid,process=name,title=title.ToString()};
  }
  public static WindowRow Foreground(int[] allowedPids) { return Read(GetForegroundWindow(),allowedPids); }
  public static WindowRow[] Windows(int[] allowedPids) {
    var rows=new List<WindowRow>();
    EnumWindows(delegate(IntPtr h,IntPtr l) {
      if(IsWindowVisible(h)) {
        var row=Read(h,allowedPids);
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
 if(/^(?:(?:hãy|cho tôi biết|kiểm tra|xem)\s+)?(?:(?:các|những)\s+)?(?:nút(?:\s+và\s+điều khiển)?|điều khiển|thành phần giao diện)(?:\s+(?:nào|gì))?(?:\s+(?:đang hiển thị|có thể tương tác))?(?:\s+(?:trong|của)\s+(?:cửa sổ|ứng dụng)\s+(?:đang hoạt động|hiện tại))?$/iu.test(t)
 || /^(?:what|which) (?:controls|buttons)(?:\s+are\s+(?:available|visible))?\s+(?:in|on|of)\s+(?:the\s+)?(?:active|foreground|current) window$/iu.test(t)
 || /^(?:inspect|list|show) (?:the )?(?:interactive )?(?:controls|buttons) (?:in|of) (?:the )?(?:active|foreground|current) window$/iu.test(t))return {scope:'controls'};
 return null;
}
function matchSystemResources(input){
 const t=String(input).normalize('NFC').trim();
 return /(?:kiểm tra|xem|đọc|check|show|get)\s+(?:giúp tôi\s+)?(?:tài nguyên|mức sử dụng tài nguyên|mức dùng CPU|CPU|RAM|GPU|VRAM)|(?:tài nguyên|CPU|RAM|GPU|VRAM).{0,60}(?:hiện tại|đang dùng|còn trống|đang sử dụng|usage|available|free)/iu.test(t)
   ||/(?:máy|máy tính|computer).{0,40}(?:còn bao nhiêu|how much).{0,30}(?:ram|memory|gpu|vram|cpu)/iu.test(t)
   ||/(?:how much|check|show|get).{0,50}(?:cpu|ram|memory|gpu|vram|system resources)/iu.test(t);
}
async function readSystemResources({run=promisify(execFile),cpuSnapshot=os.cpus,memoryTotal=os.totalmem,memoryFree=os.freemem,sampleMs=150,signal}={}){
 const before=cpuSnapshot();
 await new Promise((resolve,reject)=>{
  if(signal?.aborted)return reject(signal.reason||Object.assign(new Error('Cancelled'),{name:'AbortError'}));
  let timer;
  const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
  const abort=()=>{cleanup();reject(signal.reason||Object.assign(new Error('Cancelled'),{name:'AbortError'}));};
  timer=setTimeout(()=>{cleanup();resolve();},sampleMs);
  signal?.addEventListener('abort',abort,{once:true});
 });
 if(signal?.aborted)throw signal.reason||Object.assign(new Error('Cancelled'),{name:'AbortError'});
 const after=cpuSnapshot();
 const delta=after.map((cpu,i)=>{
  const a=before[i]?.times||{},b=cpu.times||{};
  const total=Object.values(b).reduce((sum,value)=>sum+value,0)-Object.values(a).reduce((sum,value)=>sum+value,0);
  const idle=(b.idle||0)-(a.idle||0);
  return total>0?Math.max(0,Math.min(100,(total-idle)*100/total)):null;
 }).filter(value=>value!==null);
 const totalBytes=memoryTotal(),freeBytes=memoryFree(),usedBytes=Math.max(0,totalBytes-freeBytes);
 let gpu=null;
 try{
  const {stdout}=await run('nvidia-smi',['--query-gpu=name,utilization.gpu,memory.used,memory.total','--format=csv,noheader,nounits'],{windowsHide:true,timeout:1500,maxBuffer:4096,shell:false,signal});
  const rows=String(stdout||'').trim().split(/\r?\n/).filter(Boolean).map(line=>{
   const parts=line.split(',').map(value=>value.trim());
   if(parts.length<4)return null;
   const [name,utilizationPercent,usedMiB,totalMiB]=parts;
   if(!name||![utilizationPercent,usedMiB,totalMiB].every(value=>/^\d+(?:\.\d+)?$/.test(value)))return null;
   return {name,utilizationPercent:Number(utilizationPercent),usedMiB:Number(usedMiB),totalMiB:Number(totalMiB)};
  }).filter(Boolean);
  if(rows.length)gpu=rows;
 }catch(error){if(signal?.aborted)throw signal.reason||error;}
 return {cpu:{logicalCores:after.length,utilizationPercent:delta.length?Math.round(delta.reduce((a,b)=>a+b,0)/delta.length):null},memory:{totalMiB:Math.round(totalBytes/1048576),usedMiB:Math.round(usedBytes/1048576),freeMiB:Math.round(freeBytes/1048576),usedPercent:totalBytes?Math.round(usedBytes*100/totalBytes):null},gpu};
}
function formatSystemResources(value,{voice=false}={}){
 const cpu=value.cpu.utilizationPercent===null?'chưa đo được':`${value.cpu.utilizationPercent}%`;
 const memory=`RAM đang dùng ${value.memory.usedMiB}/${value.memory.totalMiB} MiB (${value.memory.usedPercent}%), còn ${value.memory.freeMiB} MiB`;
 const gpu=Array.isArray(value.gpu)&&value.gpu.length?value.gpu.map(item=>`${item.name}: GPU ${item.utilizationPercent}%, VRAM ${item.usedMiB}/${item.totalMiB} MiB`).join('; '):'chưa đọc được số liệu GPU/VRAM từ nvidia-smi';
 const text=`CPU ${cpu}, ${value.cpu.logicalCores} luồng logic; ${memory}; ${gpu}.`;
 return voice?text:text.replace('; ', '\n').replace(/; /g,'\n');
}
function parseSnapshot(raw,scope) {
 const parsed=JSON.parse(String(raw).replace(/^\uFEFF/,'').trim());
 if(!parsed||parsed.scope!==scope||!Array.isArray(parsed.windows)||parsed.windows.length>31)throw Error('Invalid Windows observation');
 const windows=parsed.windows.map(w=>{
   if(!w||!Number.isSafeInteger(w.pid)||w.pid<=0||typeof w.handle!=='string'||!/^[0-9A-F]+$/i.test(w.handle)||typeof w.process!=='string'||typeof w.title!=='string'||w.title.length>300)throw Error('Invalid window record');
   const row={handle:w.handle,pid:w.pid,process:w.process.slice(0,100),title:w.title.replace(/[\r\n\u0000-\u001f]/g,' ').trim()};
   if(scope==='controls'){
     const types=['Button','CheckBox','RadioButton','ComboBox','MenuItem','TabItem','ListItem','TreeItem','Hyperlink','SplitButton','Slider','Spinner','DataGrid','Tab','Menu','Toolbar','ToolBar','List','Tree','Table','Header'];
     const patterns=['Invoke','SelectionItem','Toggle','ExpandCollapse','ScrollItem'];
     if(!Array.isArray(w.controls)||w.controls.length>60)throw Error('Invalid UI Automation controls');
     row.controls=w.controls.map(c=>{
       if(!c||!types.includes(c.type)||typeof c.name!=='string'||c.name.length>120||typeof c.automationId!=='string'||c.automationId.length>100||!Array.isArray(c.patterns)||c.patterns.length>5||!c.patterns.every(p=>patterns.includes(p)))throw Error('Invalid UI Automation control');
       return {type:c.type,name:c.name.replace(/[\r\n\u0000-\u001f]/g,' ').trim(),automationId:c.automationId.replace(/[\r\n\u0000-\u001f]/g,' ').trim(),patterns:[...new Set(c.patterns)]};
     });
   }
   return row;
 });
 if(scope==='foreground'&&windows.length>1)throw Error('Invalid foreground snapshot');
 if(scope==='controls'&&windows.length>1)throw Error('Invalid UI Automation foreground snapshot');
 return {scope,windows:windows.slice(0,30),truncated:windows.length>30};
}
function parseAllowedPids(value) {
 if(value===undefined||value===null||String(value).trim()==='')return null;
 const parts=String(value).split(',').map(part=>part.trim());
 if(parts.length>32||parts.some(part=>!/^[1-9]\d{0,9}$/.test(part)||Number(part)>2147483647))throw Error('JARVIS_COMPUTER_ALLOWED_PIDS must be a comma-separated list of at most 32 positive process IDs.');
 const pids=[...new Set(parts.map(Number))];
 if(pids.length!==parts.length)throw Error('JARVIS_COMPUTER_ALLOWED_PIDS must not contain duplicate process IDs.');
 return pids;
}
function observe(scope,{signal,run=execFile,platform=process.platform,windowHandle}={}) {
 if(platform!=='win32')return Promise.reject(Error('Windows only'));
 if(!['foreground','windows','controls'].includes(scope))return Promise.reject(Error('Invalid scope'));
 if(windowHandle!==undefined&&(scope!=='controls'||typeof windowHandle!=='string'||!/^[0-9A-F]{1,16}$/i.test(windowHandle)))return Promise.reject(Error('Invalid UI Automation window target'));
 let allowedPids;
 try{allowedPids=parseAllowedPids(process.env.JARVIS_COMPUTER_ALLOWED_PIDS);}catch(error){return Promise.reject(error);}
 if(signal?.aborted)return Promise.reject(signal.reason||Error('Cancelled'));
 const pidArray=allowedPids?`@(${allowedPids.join(',')})`:'$null';
 const suffix=scope==='foreground'
  ? `\n$allowedPids=${pidArray};$r=@([BenWindowObserver]::Foreground($allowedPids) | Where-Object { $_ -ne $null });`
  : scope==='windows' ? `\n$allowedPids=${pidArray};$r=@([BenWindowObserver]::Windows($allowedPids));` : String.raw`
$allowedPids=${pidArray}
$targetHandle='${windowHandle||''}'
$foreground=if($targetHandle){@([BenWindowObserver]::Windows($allowedPids)|Where-Object {$_.handle -ceq $targetHandle}|Select-Object -First 1)}else{@([BenWindowObserver]::Foreground($allowedPids))}
$foreground=@($foreground|Where-Object {$_ -ne $null})|Select-Object -First 1
$r=@()
if($null -ne $foreground){
  Add-Type -AssemblyName UIAutomationClient
  $root=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]([Convert]::ToInt64($foreground.handle,16)))
  $walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
  $state=@{controls=[System.Collections.Generic.List[object]]::new();visited=0;walker=$walker;visit=$null}
  $state.visit={ param($element,$depth,$state)
    if($null -eq $element -or $depth -gt 5 -or $state.visited -ge 400 -or $state.controls.Count -ge 60){return}
    $state.visited++
    try{
      $current=$element.Current
      $type=[string]$current.ControlType.ProgrammaticName
      if($type.StartsWith('ControlType.')){$type=$type.Substring(12)}
      $allowed=@('Button','CheckBox','RadioButton','ComboBox','MenuItem','TabItem','ListItem','TreeItem','Hyperlink','SplitButton','Slider','Spinner','DataGrid','Tab','Menu','Toolbar','ToolBar','List','Tree','Table','Header')
      if(-not $current.IsOffscreen -and $allowed -contains $type){
        $name=([string]$current.Name -replace '[\r\n\u0000-\u001f]',' ').Trim()
        if($name.Length -gt 120){$name=$name.Substring(0,120)}
        $automationId=([string]$current.AutomationId -replace '[\r\n\u0000-\u001f]',' ').Trim()
        if($automationId.Length -gt 100){$automationId=$automationId.Substring(0,100)}
        if($name -or $automationId){
          $patterns=@()
          $patternTypes=@{Invoke=[System.Windows.Automation.InvokePattern];SelectionItem=[System.Windows.Automation.SelectionItemPattern];Toggle=[System.Windows.Automation.TogglePattern];ExpandCollapse=[System.Windows.Automation.ExpandCollapsePattern];ScrollItem=[System.Windows.Automation.ScrollItemPattern]}
          foreach($patternName in @('Invoke','SelectionItem','Toggle','ExpandCollapse','ScrollItem')){
            try{$patternId=$patternTypes[$patternName].GetField('Pattern').GetValue($null);$null=$element.GetCurrentPattern($patternId);$patterns+=,$patternName}catch{}
          }
          $state.controls.Add(@{type=$type;name=$name;automationId=$automationId;patterns=@($patterns|Select-Object -Unique)})
        }
      }
      $child=$state.walker.GetFirstChild($element)
      while($null -ne $child -and $state.visited -lt 400 -and $state.controls.Count -lt 60){
        $next=$state.walker.GetNextSibling($child)
        & $state.visit $child ($depth+1) $state
        $child=$next
      }
    }catch{}
  }
  & $state.visit $root 0 $state
  $r=@(@{handle=$foreground.handle;pid=$foreground.pid;process=$foreground.process;title=$foreground.title;controls=@($state.controls.ToArray())})
}
`;
 const script=SCRIPT+suffix+"\n@{scope='"+scope+"';windows=$r}|ConvertTo-Json -Depth 6 -Compress";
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
 if(snapshot.scope==='controls'){
   const window=snapshot.windows[0];
   if(!window)return 'Tôi chưa tìm thấy cửa sổ đang hoạt động để kiểm tra.';
   const controls=window.controls||[];
   if(!controls.length)return 'Cửa sổ đang hoạt động: '+label(window)+'. Tôi chưa tìm thấy điều khiển ngữ nghĩa có tên.';
   const rows=controls.map(c=>[c.type,c.name||c.automationId,c.patterns.length?'['+c.patterns.join(', ')+']':''].filter(Boolean).join(' — '));
   return 'Điều khiển đang hiển thị trong '+label(window)+' ('+rows.length+'):'+ (voice?' '+rows.slice(0,10).join('; '):'\n'+rows.slice(0,40).map((x,i)=>(i+1)+'. '+x).join('\n'))+(rows.length>40?'\nDanh sách đã được giới hạn.':'');
 }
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
 {args:{scope:'windows'},description:'Liệt kê ứng dụng hoặc cửa sổ đang mở trên máy tính hiện tại',examples:['Liệt kê các cửa sổ đang mở','Máy tính đang mở những ứng dụng nào','Cho tôi biết các ứng dụng đang mở','What windows are open']},
 {args:{scope:'controls'},description:'Đọc tên và loại điều khiển ngữ nghĩa đang hiển thị trong cửa sổ hiện tại; bỏ qua nội dung trường nhập và tài liệu',examples:['Cho tôi biết những nút và điều khiển nào đang hiển thị trong cửa sổ hiện tại','Những thành phần giao diện nào có thể tương tác','What controls are available in the active window']}
 ],execute:async ({scope})=>reader?format(await reader(scope),{voice:ctx.voice===true}):'Computer Awareness chưa được bật trong Core đang chạy. Hãy khởi động lại Core với JARVIS_COMPUTER_AWARENESS=1.'});
 addObservation({name:'system_resources',schema:{type:'object',properties:{},required:[],additionalProperties:false},match:matchSystemResources,intents:[
  {args:{},description:'Đo nhanh mức sử dụng CPU, RAM và GPU/VRAM hiện tại trên máy',examples:['Kiểm tra tài nguyên máy đang sử dụng','Máy tính còn bao nhiêu RAM và VRAM','Đọc mức dùng CPU và bộ nhớ hiện tại','Check current CPU, RAM, GPU and VRAM usage','How much memory is available on this computer']}
 ],match:input=>matchSystemResources(input)?{}:null,execute:async()=>formatSystemResources(await readSystemResources({signal:ctx.signal}),{voice:ctx.voice===true})});
}
module.exports=Object.assign(register,{match,matchSystemResources,readSystemResources,formatSystemResources,observe,parseSnapshot,parseAllowedPids,format,displayApps,SCHEMA});
