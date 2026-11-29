$ErrorActionPreference = 'Stop'
# Only stop the Node process tree serving this checkout on the local BEN port.
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$port = 3876
$listeners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
if ($listeners.Count -eq 0) { exit 0 }
$ids = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
if ($ids.Count -ne 1) { throw 'Cannot uniquely identify BEN server; no process stopped.' }
$ownerId = [int]$ids[0]
$all = @(Get-CimInstance Win32_Process)
$owner = $all | Where-Object ProcessId -eq $ownerId | Select-Object -First 1
if (-not $owner -or $owner.Name -ne 'node.exe' -or $owner.CommandLine -notmatch '(?i)(?:^|[\\/\s"])(?:app[\\/]server\.js)(?:["\s]|$)') {
    throw 'Port 3876 belongs to another process; no process stopped.'
}
# The bridge starts jarvis_v7.js with an absolute path. Verify checkout ownership
# using that direct child, not merely the port or an ambiguous relative path.
$corePath = Join-Path $root 'jarvis_v7.js'
$core = @($all | Where-Object {
    $_.ParentProcessId -eq $ownerId -and $_.Name -eq 'node.exe' -and
    $_.CommandLine -and $_.CommandLine.IndexOf($corePath,[StringComparison]::OrdinalIgnoreCase) -ge 0
})
if ($core.Count -ne 1) { throw 'Cannot verify BEN checkout ownership; no process stopped.' }
try {
    $status = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/status" -TimeoutSec 2
    if ($status.busy -eq $true) { throw 'BEN is busy; finish the current request first.' }
} catch { throw "Cannot safely restart BEN: $($_.Exception.Message)" }
# taskkill terminates descendants (including this Core's MCP children), not
# unrelated Node, LM Studio, or browser processes.
Write-Host '[JARVIS] Restarting previous Core for this checkout...'
& "$env:SystemRoot\System32\taskkill.exe" /PID $ownerId /T /F
if ($LASTEXITCODE -ne 0) { throw 'Failed to stop previous BEN process tree.' }
for ($i=0; $i -lt 40; $i++) {
    if (-not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) { exit 0 }
    Start-Sleep -Milliseconds 250
}
throw 'BEN port is still occupied; startup cancelled.'
