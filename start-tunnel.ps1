$ErrorActionPreference = 'Stop'

$tailscale = Get-Command tailscale -ErrorAction SilentlyContinue
if (-not $tailscale) {
    throw 'Tailscale is not installed. Install and sign in to Tailscale first.'
}

Write-Host 'Starting the public HTTPS Funnel for the local Invigilator server on port 3000.'
Write-Host 'The Tailscale URL will be printed below. Share that URL only with intended users.'
& tailscale funnel --bg 3000
if ($LASTEXITCODE -ne 0) {
    throw 'Tailscale Funnel could not be started. Check that Funnel is enabled for this tailnet.'
}
