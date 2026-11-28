$ErrorActionPreference='Stop'
$dir=Join-Path $PSScriptRoot 'resources'
New-Item -ItemType Directory -Force $dir | Out-Null
$base='https://raw.githubusercontent.com/cmusphinx/cmudict/74790861f652b15e4ac49015a90074ad62a27690/'
Invoke-WebRequest -UseBasicParsing ($base+'cmudict.dict') -OutFile (Join-Path $dir 'cmudict.dict')
Invoke-WebRequest -UseBasicParsing ($base+'LICENSE') -OutFile (Join-Path $dir 'CMUDICT_LICENSE')
Write-Host 'Dictionary ready. Restart JARVIS.'
