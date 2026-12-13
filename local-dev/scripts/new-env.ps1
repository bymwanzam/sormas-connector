<#
.SYNOPSIS
  Creates local-dev/.env with the SORMAS service account the gateway uses.

.DESCRIPTION
  Asks for the SORMAS username and password (the password is not echoed),
  encodes them for HTTP Basic auth and writes .env from .env.example.
  The SORMAS user's role must have the SORMAS_REST user right.

.EXAMPLE
  .\scripts\new-env.ps1 -SormasUser connector_rest
#>
param(
    [Parameter(Mandatory = $true)][string]$SormasUser,
    [string]$SormasUrl = 'http://host.docker.internal:6080'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $root '.env'
$example = Join-Path $root '.env.example'

if (Test-Path $envFile) {
    $answer = Read-Host ".env already exists. Overwrite it? (y/N)"
    if ($answer -notmatch '^[yY]') { Write-Host 'Left .env unchanged.'; exit 0 }
}

$secure = Read-Host "Password for SORMAS user '$SormasUser'" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    $basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("${SormasUser}:$plain"))
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}

$content = (Get-Content $example -Raw) `
    -replace '(?m)^SORMAS_BASIC_AUTH=.*$', "SORMAS_BASIC_AUTH=$basic" `
    -replace '(?m)^SORMAS_URL=.*$', "SORMAS_URL=$SormasUrl"

# UTF-8 without BOM, so docker compose reads the first line correctly.
[IO.File]::WriteAllText($envFile, $content, (New-Object Text.UTF8Encoding $false))
Write-Host "Wrote $envFile"
