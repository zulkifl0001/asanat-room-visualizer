$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
& "$projectRoot/work/premium-venv/Scripts/python.exe" "$PSScriptRoot/floor_server.py"
