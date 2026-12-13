<#
.SYNOPSIS
  Downloads the public DHIS2 Sierra Leone demo database (about 85 MB) into
  local-dev/db-dump, where PostgreSQL loads it the first time the stack starts.

.NOTES
  The demo database holds made-up data only. Its places are in Sierra Leone,
  so they will not match Ghanaian SORMAS places by name: use it to try the app,
  and DHIMS2 test metadata to test real matching.
#>
param([string]$Version = '2.41')

$ErrorActionPreference = 'Stop'
$dumpDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'db-dump'
New-Item -ItemType Directory -Force $dumpDir | Out-Null
$target = Join-Path $dumpDir 'dhis2-db-sierra-leone.sql.gz'

if (Test-Path $target) { Write-Host "Already downloaded: $target"; exit 0 }

$url = "https://databases.dhis2.org/sierra-leone/$Version/dhis2-db-sierra-leone.sql.gz"
Write-Host "Downloading $url"
$ProgressPreference = 'SilentlyContinue'   # much faster in Windows PowerShell
Invoke-WebRequest -Uri $url -OutFile "$target.part"
Move-Item "$target.part" $target
Write-Host "Saved $target"
