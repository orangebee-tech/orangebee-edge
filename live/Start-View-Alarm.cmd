@echo off
setlocal
cd /d "%~dp0"
if not defined OB_PORT set "OB_PORT=7463"
if not defined OB_ALARM_DIR set "OB_ALARM_DIR=%CD%\view-data"
powershell.exe -NoProfile -NonInteractive -Command ^
 "$ErrorActionPreference='Stop';$exe=Join-Path (Get-Location) 'OrangeBee.exe';if(!(Test-Path -LiteralPath $exe)){$exe=Join-Path (Get-Location) 'target\release\orangebee-live.exe'};" ^
 "$base='http://127.0.0.1:'+([int]$env:OB_PORT);$proc=Start-Process -FilePath $exe -WorkingDirectory (Get-Location).Path -WindowStyle Hidden -PassThru;for($i=0;$i -lt 40;$i++){Start-Sleep -Milliseconds 250;if($proc.HasExited){throw 'Check port and view-data permissions.'};try{$html=(Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri $base).Content;if($html.Contains('production10') -and !$proc.HasExited){Write-Host ($base+'/#production');exit 0}}catch{}};throw 'Local workspace is not ready.'"
if errorlevel 1 (
 echo OrangeBee could not start. Check the local port and permissions on view-data.
 if /i not "%~1"=="--check" pause
 exit /b 1
)
if /i "%~1"=="--check" exit /b 0
start "" "http://127.0.0.1:%OB_PORT%/#production"
