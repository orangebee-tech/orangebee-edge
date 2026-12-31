@echo off
setlocal
cd /d "%~dp0"
set "OB_PORT=7433"
powershell.exe -NoProfile -NonInteractive -Command "$app=Join-Path (Get-Location) 'OrangeBee.exe'; if (-not (Test-Path -LiteralPath $app)) {exit 1}; function Test-OrangeBeeHome {try {return (Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:7433/' -TimeoutSec 1).Content.Contains('searchDevices')}catch{return $false}}; if(Test-OrangeBeeHome){exit 0}; $proc=Start-Process -FilePath $app -WorkingDirectory (Get-Location).Path -WindowStyle Hidden -PassThru; for ($i=0;$i -lt 20;$i++) {if($proc.HasExited){exit 1}; if(Test-OrangeBeeHome){exit 0}; Start-Sleep -Milliseconds 250};exit 1"
if errorlevel 1 (
 echo Could not start OrangeBee. Check the extracted folder and TCP port 7433.
 pause
 exit /b 1
)
if /i "%~1"=="--check" exit /b 0
start "" "http://127.0.0.1:7433/#assembly"
