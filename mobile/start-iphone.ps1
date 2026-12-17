param([string]$WifiAddress)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $WifiAddress) {
    $WifiAddress = node -e "const os=require('os');const entries=Object.entries(os.networkInterfaces());const wifi=entries.find(([n])=>/wi-?fi|wireless/i.test(n));console.log(wifi?.[1].find(x=>x.family==='IPv4'&&!x.internal)?.address||'');"
}
if (-not $WifiAddress) { throw 'Pass your laptop Wi-Fi IPv4 address: ./start-iphone.ps1 -WifiAddress 192.168.1.102' }
$python = Join-Path $projectRoot 'work/premium-venv/Scripts/python.exe'
try { Invoke-RestMethod 'http://127.0.0.1:4174/api/floor-health' -TimeoutSec 2 | Out-Null }
catch { Start-Process -FilePath $python -ArgumentList @('server/floor_server.py') -WorkingDirectory $projectRoot -WindowStyle Hidden }
$gateway = Start-Process -FilePath $python -ArgumentList @('server/mobile_gateway.py','--host',$WifiAddress) -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $projectRoot 'work/mobile-gateway.log') -RedirectStandardError (Join-Path $projectRoot 'work/mobile-gateway-error.log')
Start-Sleep -Seconds 2
if ($gateway.HasExited) { throw 'Could not start the gateway. Check work/mobile-gateway-error.log; it may already be running.' }
Get-Content (Join-Path $projectRoot 'work/mobile-gateway.log')
$env:REACT_NATIVE_PACKAGER_HOSTNAME = $WifiAddress
Set-Location -LiteralPath $PSScriptRoot
try { npx expo start --go --lan --port 8081 }
finally { Stop-Process -Id $gateway.Id -ErrorAction SilentlyContinue }
