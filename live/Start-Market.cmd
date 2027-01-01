@echo off
setlocal
cd /d "%~dp0"
set "OB_PORT=7653"
set "OB_EDGE_DIR="
set "OB_ALARM_DIR="
set "OB_EDGE_ID=ob-market"
set "OB_SYNC_TOKEN="
set "OB_LOCAL_ONLY=1"
if not exist "data" mkdir "data"
powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $root=(Get-Location).Path; $url='http://127.0.0.1:7653/'; $app=Join-Path $root 'OrangeBee.exe'; if(-not(Test-Path -LiteralPath $app)){exit 1}; $proc=Start-Process -FilePath $app -WorkingDirectory $root -ArgumentList @('--site','data\market') -WindowStyle Hidden -RedirectStandardOutput (Join-Path $root 'data\market.out') -RedirectStandardError (Join-Path $root 'data\market.err') -PassThru; for($i=0;$i -lt 50;$i++){Start-Sleep -Milliseconds 180; if($proc.HasExited){exit 1}; try{ $res=Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 2; if($res.StatusCode -eq 200 -and $res.Content.Contains('market-index.json') -and -not $proc.HasExited){exit 0} }catch{} };exit 1"
if errorlevel 1 (
 echo Check data\market.err and port 7653. If already running, go to http://127.0.0.1:7653/#market
 if /i not "%~1"=="--check" pause
 exit /b 1
)
if /i "%~1"=="--check" exit /b 0
start "" "http://127.0.0.1:7653/#market"
