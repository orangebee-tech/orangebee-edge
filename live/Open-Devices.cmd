@echo off
setlocal
set "OB_CONFIG=%~f1"
cd /d "%~dp0"
set "OB_PORT=7434"
if "%~1"=="" (
 echo Drag a verified OrangeBee-devices.json file onto Open-Devices.cmd.
 pause
 exit /b 1
)
powershell.exe -NoProfile -NonInteractive -Command "$app=Join-Path (Get-Location) 'OrangeBee.exe'; if (-not (Test-Path -LiteralPath $app) -or -not (Test-Path -LiteralPath $env:OB_CONFIG -PathType Leaf)) {exit 1}; $quoted=[string][char]34+$env:OB_CONFIG+[char]34; $proc=Start-Process -FilePath $app -WorkingDirectory (Get-Location).Path -ArgumentList @('--config',$quoted) -WindowStyle Hidden -PassThru; for ($i=0;$i -lt 20;$i++) {Start-Sleep -Milliseconds 250; if($proc.HasExited){exit 1}; try {$r=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:7434/' -TimeoutSec 1; if($r.Content.Contains('searchDevices') -and -not $proc.HasExited){exit 0}}catch{}};exit 1"
if errorlevel 1 (
 echo Check the JSON file and exit the previous field service on port 7434.
 pause
 exit /b 1
)
if /i "%~2"=="--check" exit /b 0
start "" "http://127.0.0.1:7434/"
