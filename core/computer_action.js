'use strict';

const { execFile } = require('node:child_process');
const path = require('node:path');

const OPERATIONS = ['invoke', 'toggle', 'select', 'expand', 'collapse'];
const CONTROL_TYPES = ['Button','CheckBox','RadioButton','ComboBox','MenuItem','TabItem','ListItem','TreeItem','Hyperlink','SplitButton','Slider','Spinner','DataGrid','Tab','Menu','Toolbar','ToolBar','List','Tree','Table','Header'];
const SCRIPT = String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
$r=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__DATA__'))|ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;using System.Text;using System.Runtime.InteropServices;using System.Diagnostics;
public static class BenActionWindow{
 [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 public static string Handle(){return GetForegroundWindow().ToInt64().ToString("X");}
 public static int Pid(){uint p;GetWindowThreadProcessId(GetForegroundWindow(),out p);return (int)p;}
 public static string Title(){var s=new StringBuilder(301);GetWindowText(GetForegroundWindow(),s,s.Capacity);return s.ToString();}
 public static string Process(){try{return System.Diagnostics.Process.GetProcessById(Pid()).ProcessName;}catch{return "";}}
}
'@
Add-Type -AssemblyName UIAutomationClient
$w=$r.window
if([BenActionWindow]::Handle() -cne $w.handle -or [BenActionWindow]::Pid() -ne $w.pid -or [BenActionWindow]::Title() -cne $w.title -or [BenActionWindow]::Process() -ine $w.process){throw 'Foreground target changed; inspect again.'}
$root=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]([Convert]::ToInt64($w.handle,16)))
$items=[System.Collections.Generic.Queue[object]]::new();$items.Enqueue(@($root,0));$matches=[System.Collections.Generic.List[object]]::new();$seen=0
while($items.Count -gt 0 -and $seen -lt 500){
 $pair=$items.Dequeue();$e=$pair[0];$depth=[int]$pair[1];$seen++
 if($null -eq $e -or $depth -gt 6){continue}
 try{$c=$e.Current;$type=$c.ControlType.ProgrammaticName -replace '^ControlType\.',''}catch{continue}
 if(-not $c.IsOffscreen -and $type -ceq $r.control.type -and $c.Name -ceq $r.control.name -and $c.AutomationId -ceq $r.control.automationId){$matches.Add($e)}
 if($matches.Count -gt 1){throw 'Selector is ambiguous; no action performed.'}
 if($depth -lt 6){try{$child=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetFirstChild($e);while($null -ne $child -and $items.Count -lt 500){$items.Enqueue(@($child,$depth+1));$child=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetNextSibling($child)}}catch{}}
}
if($matches.Count -ne 1){throw 'Exact visible control was not found uniquely.'}
$e=$matches[0];if(-not $e.Current.IsEnabled){throw 'Control is disabled.'}
$out=[ordered]@{performed=$false;operation=$r.operation;control=$r.control.name;before=$null;after=$null;verified=$false}
switch($r.operation){
 'invoke' {$p=$null;if(-not $e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$p)){throw 'InvokePattern unavailable.'};$p.Invoke();$out.performed=$true}
 'toggle' {$p=$null;if(-not $e.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern,[ref]$p)){throw 'TogglePattern unavailable.'};$out.before=[string]$p.Current.ToggleState;$p.Toggle();$out.after=[string]$p.Current.ToggleState;$out.performed=$true;$out.verified=($out.before -ne $out.after)}
 'select' {$p=$null;if(-not $e.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern,[ref]$p)){throw 'SelectionItemPattern unavailable.'};$p.Select();$out.after=[string]$p.Current.IsSelected;$out.performed=$true;$out.verified=($p.Current.IsSelected -eq $true)}
 'expand' {$p=$null;if(-not $e.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$p)){throw 'ExpandCollapsePattern unavailable.'};$p.Expand();$out.after=[string]$p.Current.ExpandCollapseState;$out.performed=$true;$out.verified=($out.after -eq 'Expanded')}
 'collapse' {$p=$null;if(-not $e.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$p)){throw 'ExpandCollapsePattern unavailable.'};$p.Collapse();$out.after=[string]$p.Current.ExpandCollapseState;$out.performed=$true;$out.verified=($out.after -eq 'Collapsed')}
 default {throw 'Unsupported operation.'}
}
$out|ConvertTo-Json -Compress
`;

function validateArgs(args) {
  const { window, control, operation } = args || {};
  const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.slice().sort().join(',');
  if (!exact(args,['window','control','operation']) || !exact(window,['handle','pid','process','title']) || !exact(control,['type','name','automationId']) ||
      !/^[0-9a-f]{1,16}$/i.test(window.handle || '') || !Number.isSafeInteger(window.pid) || window.pid < 1 ||
      typeof window.process !== 'string' || !window.process.trim() || window.process.length > 100 ||
      typeof window.title !== 'string' || window.title.length > 300 ||
      !control || typeof control.type !== 'string' || control.type.length > 32 ||
      typeof control.name !== 'string' || !control.name.trim() || control.name.length > 120 || !CONTROL_TYPES.includes(control.type) ||
      typeof control.automationId !== 'string' || control.automationId.length > 100 || !OPERATIONS.includes(operation)) {
    throw new Error('Desktop action arguments are invalid.');
  }
  return { window, control, operation };
}

function perform(args, { run = execFile, platform = process.platform, signal } = {}) {
  if (platform !== 'win32') return Promise.reject(new Error('Windows only.'));
  const request = validateArgs(args);
  if (signal?.aborted) return Promise.reject(signal.reason || new Error('Cancelled'));
  const script = SCRIPT.replace('__DATA__', Buffer.from(JSON.stringify(request), 'utf8').toString('base64'));
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => run(executable,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { windowsHide: true, timeout: 8000, maxBuffer: 32768, encoding: 'utf8', signal, shell: false },
    (error, stdout) => {
      if (error) return reject(error);
      try {
        const value = JSON.parse(String(stdout).trim());
        if (value?.performed !== true || value.operation !== request.operation || typeof value.verified !== 'boolean') throw new Error('Invalid action result.');
        resolve(value);
      } catch (parseError) { reject(parseError); }
    }));
}

function formatResult(result) {
  if (!result || result.performed !== true) return 'Thao tác UI Automation chưa được thực hiện.';
  if (result.verified) return `Đã thực hiện ${result.operation} trên “${result.control}”; trạng thái sau thao tác: ${result.after}.`;
  if (result.operation === 'invoke') return `Điều khiển “${result.control}” đã nhận InvokePattern. Hiệu ứng tiếp theo trong ứng dụng chưa được xác minh.`;
  return `Đã gọi ${result.operation} trên “${result.control}”, nhưng chưa xác minh được trạng thái sau thao tác.`;
}

module.exports = { OPERATIONS, CONTROL_TYPES, SCRIPT, validateArgs, perform, formatResult };
