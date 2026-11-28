param([switch]$StaticOnly)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
$env:PYTHONIOENCODING = 'utf-8'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$evalDir = Join-Path $HOME 'Documents\JARVIS_EVALUATOR'
$out = Join-Path $evalDir ('run-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $out -Force | Out-Null
$results = New-Object System.Collections.ArrayList
function Run-Check($name, $exe, [string[]]$arguments, [string]$report = '') {
    Write-Host "`n=== $name ==="
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $code = -1
    if (-not (Get-Command $exe -ErrorAction SilentlyContinue)) {
        $state = 'SKIP'; $detail = 'Executable not found'
    } else {
        $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        try {
            & $exe @arguments 2>&1 | ForEach-Object { $_.ToString() } | Tee-Object -FilePath (Join-Path $out ($name+'.log')) | ForEach-Object { if ($_ -match '^(FAIL|LIVE TEST ERROR)') { Write-Host $_ } }
            $code = $LASTEXITCODE
            $state = if ($code -eq 0) {'PASS'} else {'FAIL'}
            $detail = ''
        } catch { $state = 'FAIL'; $detail = $_.Exception.Message }
        finally { $ErrorActionPreference = $old }
    }
    if ($state -eq 'PASS' -and $report -and -not (Test-Path $report)) { $state = 'FAIL'; $detail = 'Missing expected report' }
    [void]$results.Add([pscustomobject]@{check=$name;status=$state;exitCode=$code;elapsedMs=$sw.ElapsedMilliseconds;detail=$detail})
}
function Skip-Check($name,$reason) { [void]$results.Add([pscustomobject]@{check=$name;status='SKIP';exitCode=$null;elapsedMs=0;detail=$reason}) }
$bin = Join-Path $evalDir 'node_modules\.bin'
Run-Check 'node-tests' 'node.exe' @('--test','core/tests/*.test.js')
Run-Check 'voice-tests' (Join-Path $root '.venv\Scripts\python.exe') @('-m','unittest','discover','-s','voice/tests')
$dep = Join-Path $out 'architecture-report.json'
Run-Check 'dependencies' (Join-Path $bin 'depcruise.cmd') @('--config',(Join-Path $evalDir '.dependency-cruiser.cjs'),'--output-type','json','--output-to',$dep,'jarvis_v7.js','core','app','adapters','plugins','config') $dep
$dup = Join-Path $out 'duplication-report'
Run-Check 'duplication' (Join-Path $bin 'jscpd.cmd') @('--min-lines','5','--min-tokens','50','--format','javascript,python','--ignore','**/node_modules/**,**/.venv/**,**/tests/**,**/*.bak*,**/__pycache__/**','--reporters','console,json','--output',$dup,'jarvis_v7.js','core','app','voice','adapters','plugins','config') (Join-Path $dup 'jscpd-report.json')
$lint = Join-Path $out 'complexity-report.json'
Run-Check 'complexity' (Join-Path $bin 'eslint.cmd') @('--config',(Join-Path $evalDir 'eslint.config.cjs'),'--format','json','--output-file',$lint,'jarvis_v7.js','core','app','adapters','plugins','config') $lint
function Read-Metric($name, $report, [scriptblock]$reader) {
    $row = $results | Where-Object check -eq $name
    if ($row.status -ne 'PASS') { return }
    try { & $reader $row (Get-Content $report -Raw -Encoding UTF8 | ConvertFrom-Json -ErrorAction Stop) }
    catch { $row.status='FAIL'; $row.detail='Report parsing failed: '+$_.Exception.Message }
}
Read-Metric 'complexity' $lint {
    param($row,$data)
    $w=0; $e=0
    foreach ($entry in @($data)) {
        if ($null -eq $entry.warningCount -or $null -eq $entry.errorCount) { throw 'Missing ESLint counts' }
        $w += [int]$entry.warningCount; $e += [int]$entry.errorCount
    }
    $row.detail="$w ESLint warnings, $e errors"
    if ($e -gt 0) { $row.status='FAIL' } elseif ($w -gt 0) { $row.status='WARN' }
}
Read-Metric 'duplication' (Join-Path $dup 'jscpd-report.json') {
    param($row,$data)
    if ($null -eq $data.statistics.total.percentage) { throw 'Missing duplication percentage' }
    $row.detail="$($data.statistics.total.percentage)% duplicated lines"
    if ($data.statistics.total.percentage -gt 0) { $row.status='WARN' }
}
if ($StaticOnly) { foreach ($n in @('live-agent','live-plugin','live-memory','live-retrieval','live-workflow','multi-server-mcp','live-performance','live-task')) { Skip-Check $n 'StaticOnly requested' } }
else {
    Write-Host 'Live agent test queries the local clock through Chat and Voice APIs; conversation history may change.'
    try { $ready = (Invoke-RestMethod 'http://127.0.0.1:3876/api/status' -TimeoutSec 5).ready } catch { $ready = $false }
    if ($ready) { Run-Check 'live-agent' 'node.exe' @('core/tests/live_tool_check.cjs') } else { Skip-Check 'live-agent' 'Core not ready; start JARVIS first' }
    Run-Check 'live-plugin' 'node.exe' @('evaluation/live_plugin.cjs')
    Run-Check 'live-workflow' 'node.exe' @('evaluation/live_workflow.cjs')
    Run-Check 'live-task' 'node.exe' @('evaluation/live_task.cjs')
    Run-Check 'live-memory' 'node.exe' @('evaluation/live_memory.cjs')
    Run-Check 'live-retrieval' 'node.exe' @('evaluation/live_retrieval.cjs')
    Run-Check 'multi-server-mcp' 'node.exe' @('evaluation/live_mcp_pool.cjs')
    Run-Check 'live-performance' 'node.exe' @('evaluation/live_performance.cjs')
}
if (!$StaticOnly -and $env:JARVIS_TEST_ALT_MODEL -and $env:JARVIS_TEST_ALT_MODEL -ne $(if ($env:JARVIS_LLM_MODEL) {$env:JARVIS_LLM_MODEL} else {'qwen3-4b'})) {
    $originalModel = $env:JARVIS_LLM_MODEL
    try {
        $env:JARVIS_LLM_MODEL = $env:JARVIS_TEST_ALT_MODEL
        Run-Check 'alternate-model-real' 'node.exe' @('evaluation/live_plugin.cjs')
    } finally { $env:JARVIS_LLM_MODEL = $originalModel }
} else { Skip-Check 'alternate-model-real' 'Optional: set JARVIS_TEST_ALT_MODEL to another loaded local model' }
Skip-Check 'microphone-gpu-tts' 'Needs actual microphone and audio evaluation; voice unit tests are not hardware tests'
$results | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $out 'summary.json') -Encoding UTF8
Write-Host "`n========== JARVIS EVALUATION =========="
foreach ($row in $results) {
    $log = Join-Path $out ($row.check + '.log')
    $extra = @()
    if (Test-Path $log) {
        $lines = @(Get-Content $log)
        if ($row.check -eq 'node-tests') {
            $total = $null; $passed = $null; $failed = $null
            foreach ($line in $lines) {
                if ($line -match '^.*\btests (\d+)\s*$') { $total = $Matches[1] }
                if ($line -match '^.*\bpass (\d+)\s*$') { $passed = $Matches[1] }
                if ($line -match '^.*\bfail (\d+)\s*$') { $failed = $Matches[1] }
            }
            if ($null -ne $total -and $null -ne $passed) { $extra += "Tests: $passed/$total passed; failed=$failed" }
        }
        if ($row.check -eq 'voice-tests') { $extra += @($lines | Where-Object { $_ -match '^Ran \d+ tests|^FAILED|^OK$' }) }
        if ($row.check -eq 'live-performance') { $extra += @($lines | Where-Object { $_ -match '^PERFORMANCE:|^SYSTEM:|^GPU SNAPSHOT:' }) }
        if ($row.check -eq 'live-task') { $extra += @($lines | Where-Object { $_ -match '^TASK:' }) }
        if ($row.check -eq 'live-retrieval') { $extra += @($lines | Where-Object { $_ -match '^RETRIEVAL:' }) }
        if ($row.check -eq 'live-agent') { $extra += @($lines | Where-Object { $_ -match '^LIVE RESULT:|^LATENCY ' }) }
        if ($row.status -eq 'FAIL') {
            $errors = @($lines | Where-Object { $_ -match '^FAIL|^LIVE TEST ERROR|^not ok|AssertionError|^Error:|^Traceback|^\s*at ' } | Select-Object -First 8)
            if (!$errors.Count) { $errors = @($lines | Select-Object -Last 6) }
            $extra += $errors
        }
    }
    Write-Host ("{0,-22} {1,-5} {2} ms {3}" -f $row.check,$row.status,$row.elapsedMs,$row.detail)
    foreach ($line in $extra) { Write-Host "  $line" }
}
$counts = foreach ($state in @('PASS','FAIL','WARN','SKIP')) { "$state " + @($results | Where-Object status -eq $state).Count }
Write-Host ('SUMMARY: ' + ($counts -join ' | '))
Write-Host "Reports: $out"
Write-Host "======================================="
if (@($results | Where-Object status -eq 'FAIL').Count -gt 0) { exit 1 }
if (@($results | Where-Object status -eq 'SKIP').Count -gt 0) { exit 2 }
exit 0
