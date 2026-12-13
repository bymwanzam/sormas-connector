<#
.SYNOPSIS
  Asks for the SORMAS service account, checks it, and starts the gateway.
  The password is not shown, and is stored (encoded) only in .env in this folder.
#>
param([string]$SormasUser)

$ErrorActionPreference = 'Stop'
if (-not $SormasUser) { $SormasUser = Read-Host 'SORMAS service username' }
$secure = Read-Host "Password for SORMAS user '$SormasUser'" -AsSecureString
$plain = (New-Object Net.NetworkCredential('', $secure)).Password
$basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("${SormasUser}:$plain"))
$plain = $null

try {
    $version = Invoke-RestMethod -Uri 'http://127.0.0.1:6180/sormas-rest/info/version' -Headers @{ Authorization = "Basic $basic" } -TimeoutSec 60
} catch {
    Write-Host "SORMAS did not accept this login: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'Nothing was changed.'
    exit 1
}
Write-Host "SORMAS $version accepted the login."

[IO.File]::WriteAllText((Join-Path $PSScriptRoot '.env'), "SORMAS_BASIC_AUTH=$basic`n", (New-Object Text.UTF8Encoding $false))
docker compose -f (Join-Path $PSScriptRoot 'compose.yml') up -d
if ($LASTEXITCODE -ne 0) { exit 1 }
Write-Host ''
Write-Host 'Gateway started. In the DHIS2 app, set the SORMAS REST address to:'
Write-Host '  http://127.0.0.1:8091/sormas-rest/'
