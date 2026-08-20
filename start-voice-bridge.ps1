$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Node.js 18 or later is required. Install Node.js, reopen PowerShell, and run this script again.'
}

if (-not (Test-Path (Join-Path $PSScriptRoot 'node_modules'))) {
    Write-Host 'Installing local Node dependencies...'
    npm install
}

$env:CODEX_APP_SERVER_URL = 'ws://127.0.0.1:4500'
$env:CODEX_WORKSPACE = 'C:\CodexVoiceBridge'
$env:VOICE_BRIDGE_HOST = '127.0.0.1'
$env:VOICE_BRIDGE_PORT = '4511'

npm start
