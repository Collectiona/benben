$ErrorActionPreference = 'Stop'

$native = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class BenAppContainerSmoke {
    const uint EXTENDED_STARTUPINFO_PRESENT=0x00080000, CREATE_SUSPENDED=0x00000004, CREATE_NO_WINDOW=0x08000000, CREATE_UNICODE_ENVIRONMENT=0x00000400;
    const uint JOB_OBJECT_LIMIT_PROCESS_TIME=0x00000002, JOB_OBJECT_LIMIT_ACTIVE_PROCESS=0x00000008,
        JOB_OBJECT_LIMIT_PROCESS_MEMORY=0x00000100, JOB_OBJECT_LIMIT_JOB_MEMORY=0x00000200, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE=0x00002000;
    const uint WAIT_OBJECT_0=0, WAIT_TIMEOUT=258;
    static readonly IntPtr PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES=(IntPtr)0x00020009;
    static readonly IntPtr PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY=(IntPtr)0x0002000E;
    [StructLayout(LayoutKind.Sequential)] struct SecurityCapabilities { public IntPtr AppContainerSid; public IntPtr Capabilities; public uint CapabilityCount; public uint Reserved; }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct StartupInfo { public uint cb; public string reserved,desktop,title; public uint x,y,xSize,ySize,xCountChars,yCountChars,fillAttribute,flags; public ushort showWindow,reserved2; public IntPtr reserved2Ptr,stdInput,stdOutput,stdError; }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo StartupInfo; public IntPtr AttributeList; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInformation { public IntPtr Process,Thread; public uint ProcessId,ThreadId; }
    [StructLayout(LayoutKind.Sequential)] struct BasicLimitInformation { public long PerProcessUserTimeLimit,PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize,MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass,SchedulingClass; }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong ReadOperationCount,WriteOperationCount,OtherOperationCount,ReadTransferCount,WriteTransferCount,OtherTransferCount; }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimitInformation { public BasicLimitInformation BasicLimitInformation; public IoCounters IoInfo; public UIntPtr ProcessMemoryLimit,JobMemoryLimit,PeakProcessMemoryUsed,PeakJobMemoryUsed; }

    [DllImport("kernel32.dll", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returnSize);
    [DllImport("kernel32.dll", SetLastError=true,CharSet=CharSet.Unicode,EntryPoint="CreateProcessW")] static extern bool CreateProcess(string app,StringBuilder cmd,IntPtr processAttrs,IntPtr threadAttrs,bool inherit,uint flags,IntPtr env,string cwd,ref StartupInfoEx startup,out ProcessInformation info);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs,string name);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int infoClass,IntPtr info,uint size);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint millis);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    static Exception Last(string api){return new Win32Exception(Marshal.GetLastWin32Error(),api);}

    public static int Run(string executable,string args,string cwd,IntPtr appSid,IntPtr environment,string desktopName,int timeoutMs,int memoryMb) {
        IntPtr size=IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref size);
        IntPtr attributes=Marshal.AllocHGlobal(size); IntPtr capsPtr=IntPtr.Zero,childPtr=IntPtr.Zero,job=IntPtr.Zero; bool attributesInitialized=false; ProcessInformation pi=new ProcessInformation();
        try {
            if(!InitializeProcThreadAttributeList(attributes,2,0,ref size))throw Last("InitializeProcThreadAttributeList");
            attributesInitialized=true;
            SecurityCapabilities caps=new SecurityCapabilities{AppContainerSid=appSid,Capabilities=IntPtr.Zero,CapabilityCount=0,Reserved=0};
            capsPtr=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SecurityCapabilities)));Marshal.StructureToPtr(caps,capsPtr,false);
            if(!UpdateProcThreadAttribute(attributes,0,PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,capsPtr,(IntPtr)Marshal.SizeOf(typeof(SecurityCapabilities)),IntPtr.Zero,IntPtr.Zero))throw Last("Set AppContainer security capabilities");
            childPtr=Marshal.AllocHGlobal(sizeof(int));Marshal.WriteInt32(childPtr,1);
            if(!UpdateProcThreadAttribute(attributes,0,PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY,childPtr,(IntPtr)sizeof(int),IntPtr.Zero,IntPtr.Zero))throw Last("Set child process restriction");
            StartupInfoEx startup=new StartupInfoEx();startup.StartupInfo.cb=(uint)Marshal.SizeOf(typeof(StartupInfoEx));startup.StartupInfo.desktop="WinSta0\\"+desktopName;startup.AttributeList=attributes;
            StringBuilder command=new StringBuilder("\""+executable+"\" "+args);
            if(!CreateProcess(executable,command,IntPtr.Zero,IntPtr.Zero,false,EXTENDED_STARTUPINFO_PRESENT|CREATE_SUSPENDED|CREATE_NO_WINDOW|CREATE_UNICODE_ENVIRONMENT,environment,cwd,ref startup,out pi)){int error=Marshal.GetLastWin32Error();throw new Win32Exception(error,"CreateProcess in AppContainer failed with Win32 "+error);}
            job=CreateJobObject(IntPtr.Zero,null);if(job==IntPtr.Zero)throw Last("CreateJobObject");
            ExtendedLimitInformation limits=new ExtendedLimitInformation();
            limits.BasicLimitInformation.LimitFlags=JOB_OBJECT_LIMIT_PROCESS_TIME|JOB_OBJECT_LIMIT_ACTIVE_PROCESS|JOB_OBJECT_LIMIT_PROCESS_MEMORY|JOB_OBJECT_LIMIT_JOB_MEMORY|JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            limits.BasicLimitInformation.PerProcessUserTimeLimit=120L*10000000L;limits.BasicLimitInformation.ActiveProcessLimit=1;
            UIntPtr memory=(UIntPtr)((ulong)memoryMb*1024UL*1024UL);limits.ProcessMemoryLimit=memory;limits.JobMemoryLimit=memory;
            IntPtr limitPtr=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(ExtendedLimitInformation)));
            try{Marshal.StructureToPtr(limits,limitPtr,false);if(!SetInformationJobObject(job,9,limitPtr,(uint)Marshal.SizeOf(typeof(ExtendedLimitInformation))))throw Last("Set resource limits");}
            finally{Marshal.FreeHGlobal(limitPtr);}
            if(!AssignProcessToJobObject(job,pi.Process))throw Last("Assign process to resource job");
            if(ResumeThread(pi.Thread)==0xffffffff)throw Last("ResumeThread");
            uint wait=WaitForSingleObject(pi.Process,(uint)timeoutMs);
            if(wait==WAIT_TIMEOUT){TerminateJobObject(job,124);WaitForSingleObject(pi.Process,5000);return 124;}
            if(wait!=WAIT_OBJECT_0)throw Last("WaitForSingleObject");
            uint code;if(!GetExitCodeProcess(pi.Process,out code))throw Last("GetExitCodeProcess");return (int)code;
        } finally {
            if(pi.Thread!=IntPtr.Zero)CloseHandle(pi.Thread);if(pi.Process!=IntPtr.Zero)CloseHandle(pi.Process);if(job!=IntPtr.Zero)CloseHandle(job);
            if(attributes!=IntPtr.Zero){if(attributesInitialized)DeleteProcThreadAttributeList(attributes);Marshal.FreeHGlobal(attributes);}if(capsPtr!=IntPtr.Zero)Marshal.FreeHGlobal(capsPtr);if(childPtr!=IntPtr.Zero)Marshal.FreeHGlobal(childPtr);
        }
    }
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] public static extern int CreateAppContainerProfile(string name,string display,string description,IntPtr capabilities,uint count,out IntPtr sid);
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] public static extern int DeriveAppContainerSidFromAppContainerName(string name,out IntPtr sid);
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] public static extern int GetAppContainerFolderPath(string sid,out IntPtr path);
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] public static extern int DeleteAppContainerProfile(string name);
    [DllImport("advapi32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool ConvertSidToStringSid(IntPtr sid,out IntPtr stringSid);
    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int Length; public IntPtr Descriptor; public bool InheritHandle; }
    [DllImport("advapi32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string sddl,uint revision,out IntPtr descriptor,IntPtr size);
    [DllImport("user32.dll",SetLastError=true,CharSet=CharSet.Unicode,EntryPoint="CreateDesktopW")] static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr devmode,uint flags,uint desiredAccess,ref SecurityAttributes attributes);
    [DllImport("user32.dll",SetLastError=true)] public static extern bool CloseDesktop(IntPtr desktop);
    public static IntPtr CreatePrivateDesktop(IntPtr sid,out string name){IntPtr sidText=IntPtr.Zero,descriptor=IntPtr.Zero;try{if(!ConvertSidToStringSid(sid,out sidText))throw Last("ConvertSidToStringSid");string sidString=Marshal.PtrToStringUni(sidText);string sddl="D:P(A;;0x000F01FF;;;IU)(A;;0x000F01FF;;;"+sidString+")S:(ML;;NW;;;LW)";if(!ConvertStringSecurityDescriptorToSecurityDescriptor(sddl,1,out descriptor,IntPtr.Zero))throw Last("ConvertStringSecurityDescriptorToSecurityDescriptor");name="BenAppContainerSmoke-"+Guid.NewGuid().ToString("N");SecurityAttributes attributes=new SecurityAttributes{Length=Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=descriptor,InheritHandle=false};IntPtr desktop=CreateDesktop(name,IntPtr.Zero,IntPtr.Zero,0,0x000F01FF,ref attributes);if(desktop==IntPtr.Zero)throw Last("CreateDesktop");return desktop;}finally{if(descriptor!=IntPtr.Zero)LocalFree(descriptor);if(sidText!=IntPtr.Zero)LocalFree(sidText);}}
    [DllImport("kernel32.dll")] public static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("ole32.dll")] static extern void CoTaskMemFree(IntPtr memory);
    public static string Folder(IntPtr sid){IntPtr sidText=IntPtr.Zero,p=IntPtr.Zero;if(!ConvertSidToStringSid(sid,out sidText))throw Last("ConvertSidToStringSid");try{int hr=GetAppContainerFolderPath(Marshal.PtrToStringUni(sidText),out p);if(hr<0)Marshal.ThrowExceptionForHR(hr);return Marshal.PtrToStringUni(p);}finally{if(p!=IntPtr.Zero)CoTaskMemFree(p);if(sidText!=IntPtr.Zero)LocalFree(sidText);}}
}
'@
Add-Type -TypeDefinition $native

$identity = 'BEN.ActionEngine.Smoke.' + [guid]::NewGuid().ToString('N')
$sid = [IntPtr]::Zero
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('ben-appcontainer-smoke-' + [guid]::NewGuid().ToString('N'))
$listener = $null
$profileCreated = $false
$desktop = [IntPtr]::Zero
$desktopName = $null
try {
  [IO.Directory]::CreateDirectory($scratch) | Out-Null
  $hr = [BenAppContainerSmoke]::CreateAppContainerProfile($identity,'BEN isolated execution smoke','Temporary isolated execution test',[IntPtr]::Zero,0,[ref]$sid)
  if($hr -lt 0){[Runtime.InteropServices.Marshal]::ThrowExceptionForHR($hr)}
  $profileCreated = $true
  $work = Join-Path $scratch 'work'
  [IO.Directory]::CreateDirectory($work) | Out-Null
  $workAcl = Get-Acl -LiteralPath $work
  $appIdentity = [Security.Principal.SecurityIdentifier]::new($sid)
  $workAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($appIdentity,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
  Set-Acl -LiteralPath $work -AclObject $workAcl
  $outside = Join-Path $scratch 'outside-sentinel.txt'
  [IO.File]::WriteAllText($outside,'synthetic sentinel only')
  $result = Join-Path $work 'result.json'
  $nodeSource=(Get-Command node -ErrorAction Stop).Source
  # Place the runtime beneath the SID-authorized scratch directory so the
  # AppContainer can load its image without granting access to the host tool dir.
  $node=Join-Path $work 'node.exe'
  Copy-Item -LiteralPath $nodeSource -Destination $node
  $appContainerFolder=[BenAppContainerSmoke]::Folder($sid)
  $appContainerTemp=Join-Path $appContainerFolder 'Temp'
  [IO.Directory]::CreateDirectory($appContainerTemp) | Out-Null
  $nodeDirectory=[IO.Path]::GetDirectoryName($node)
  $driveDirectories=@{}
  $driveDirectories[([IO.Path]::GetPathRoot($work).TrimEnd('\'))]=$work
  $driveDirectories[([IO.Path]::GetPathRoot($nodeDirectory).TrimEnd('\'))]=$nodeDirectory
  $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
  $listener.Start();$port=([Net.IPEndPoint]$listener.LocalEndpoint).Port
  $probe = @'
const fs=require('node:fs'),net=require('node:net'),cp=require('node:child_process');
const [outside,result,port]=process.argv.slice(2);let outsideRead='blocked',loopback='blocked',childProcess='blocked';
try{fs.readFileSync(outside,'utf8');outsideRead='allowed'}catch{}
try{const attempt=cp.spawnSync(process.execPath,['-e','process.exit(0)']);if(!attempt.error)childProcess='allowed'}catch{}
const server=net.createServer();server.listen(Number(port),'127.0.0.1',()=>{loopback='allowed';server.close(finish)});
server.on('error',finish);function finish(){try{fs.writeFileSync(result,JSON.stringify({outsideRead,loopback,childProcess,workspaceWrite:'ok'}))}catch{process.exitCode=3}}
'@
  $scriptPath=Join-Path $work 'probe.cjs';[IO.File]::WriteAllText($scriptPath,$probe,[Text.UTF8Encoding]::new($false))
  $timeoutScript=Join-Path $work 'timeout.cjs';[IO.File]::WriteAllText($timeoutScript,'while(true){}',[Text.UTF8Encoding]::new($false))
  # CreateProcessW expects a UTF-16 block containing multiple NUL-delimited
  # entries. StringToHGlobalUni stops at the first embedded NUL, silently
  # truncating this allowlist and causing ERROR_ENVVAR_NOT_FOUND (203).
  $driveEntries=@($driveDirectories.Keys | Sort-Object | ForEach-Object { "=$($_)=$($driveDirectories[$_])" })
  $envEntries=[string[]]($driveEntries + @(
    "LOCALAPPDATA=$appContainerFolder"
    "PATH=$env:WINDIR\System32"
    "SYSTEMROOT=$env:WINDIR"
    "TEMP=$appContainerTemp"
    "TMP=$appContainerTemp"
    "WINDIR=$env:WINDIR"
  ))
  $envChars=[char[]](($envEntries -join [char]0)+[char]0+[char]0)
  $envBlock=[Runtime.InteropServices.Marshal]::AllocHGlobal($envChars.Length*2)
  [Runtime.InteropServices.Marshal]::Copy($envChars,0,$envBlock,$envChars.Length)
  $desktop=[BenAppContainerSmoke]::CreatePrivateDesktop($sid,[ref]$desktopName)
  $baselineExe=Join-Path $env:WINDIR 'System32\whoami.exe'
  $baselineExit=[BenAppContainerSmoke]::Run($baselineExe,'',$work,$sid,$envBlock,$desktopName,10000,256)
  if($baselineExit -ne 0){throw "System binary AppContainer baseline exited with $baselineExit"}
  $probeArgs='"'+$scriptPath+'" "'+$outside+'" "'+$result+'" '+$port
  try{$exit=[BenAppContainerSmoke]::Run($node,$probeArgs,$work,$sid,$envBlock,$desktopName,15000,256)}finally{[Runtime.InteropServices.Marshal]::FreeHGlobal($envBlock)}
  if($exit -ne 0){throw "Node sandbox probe exited with $exit"}
  $report=ConvertFrom-Json ([IO.File]::ReadAllText($result))
  if($report.outsideRead -ne 'blocked' -or $report.loopback -ne 'blocked' -or $report.childProcess -ne 'blocked' -or $report.workspaceWrite -ne 'ok'){
    throw ('Sandbox boundary check failed: '+($report|ConvertTo-Json -Compress))
  }

  $envBlock=[Runtime.InteropServices.Marshal]::AllocHGlobal($envChars.Length*2)
  [Runtime.InteropServices.Marshal]::Copy($envChars,0,$envBlock,$envChars.Length)
  try{$timeoutExit=[BenAppContainerSmoke]::Run($node,"`"$timeoutScript`"",$work,$sid,$envBlock,$desktopName,1500,256)}finally{[Runtime.InteropServices.Marshal]::FreeHGlobal($envBlock)}
  if($timeoutExit -ne 124){throw "Sandbox wall-time cancellation failed: $timeoutExit"}
  [pscustomobject]@{pass=$true;runtime='Node.js';inheritedEnvironment='minimal allowlist';outsideFileBlocked=$true;loopbackBlocked=$true;childProcessBlocked=$true;workspaceWriteAllowed=$true;wallTimeoutKill=$true;memoryLimitMb=256;appContainer='Windows AppContainer'}|ConvertTo-Json -Compress
} finally {
  if($listener){$listener.Stop()}
  if($desktop -ne [IntPtr]::Zero){[BenAppContainerSmoke]::CloseDesktop($desktop)|Out-Null}
  if($sid -ne [IntPtr]::Zero){[BenAppContainerSmoke]::LocalFree($sid)|Out-Null}
  if($profileCreated){$deleteHr=[BenAppContainerSmoke]::DeleteAppContainerProfile($identity);if($deleteHr -lt 0){Write-Warning "Temporary AppContainer profile cleanup returned HRESULT $deleteHr"}}
  if(Test-Path -LiteralPath $scratch){
    $tempRoot=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    $target=[IO.Path]::GetFullPath($scratch)
    if([IO.Path]::GetDirectoryName($target).TrimEnd('\') -ne $tempRoot -or -not ([IO.Path]::GetFileName($target).StartsWith('ben-appcontainer-smoke-'))){throw 'Refusing to delete outside the isolated AppContainer smoke directory.'}
    Remove-Item -LiteralPath $target -Recurse -Force
  }
}
