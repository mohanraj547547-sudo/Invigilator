$ErrorActionPreference = 'Stop'

$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    throw 'Node.js 24 or newer is required. Install the current Node.js LTS release and reopen PowerShell.'
}

$nodeMajor = [int](& node -p "Number(process.versions.node.split('.')[0])")
if ($nodeMajor -lt 24) {
    throw "Node.js 24 or newer is required; found version $(& node --version)."
}

$env:NODE_ENV = 'production'
$env:PORT = '3000'
$env:INVIGILATOR_HOST = '127.0.0.1'
$env:INVIGILATOR_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Invigilator\server-data'

Write-Host "Invigilator data and backups: $env:INVIGILATOR_DATA_DIR"
Write-Host 'Keep this PowerShell window open while the server is running.'
& node (Join-Path $PSScriptRoot 'server.js')
