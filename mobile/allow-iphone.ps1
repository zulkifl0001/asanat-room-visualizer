# Run this once in an Administrator PowerShell window.
# Opens only the two test ports, on private networks, to the local subnet.
$ErrorActionPreference = 'Stop'
$existingRule = Get-NetFirewallRule -Name 'FloorStudio-iPhone-Test' -ErrorAction SilentlyContinue
if (-not $existingRule) {
    New-NetFirewallRule -Name 'FloorStudio-iPhone-Test' -DisplayName 'Floor Studio iPhone testing (private Wi-Fi)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 4175,8081 -RemoteAddress LocalSubnet -Profile Private | Out-Null
}
Write-Host 'Floor Studio iPhone testing is allowed on private Wi-Fi.'
