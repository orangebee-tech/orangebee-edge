@echo off
setlocal
cd /d "%~dp0"
if not defined OB_PORT set "OB_PORT=7454"
if not defined OB_CLOUD_PORT set "OB_CLOUD_PORT=7455"
if not defined OB_EDGE_ID set "OB_EDGE_ID=weld-01"
if not defined OB_EDGE_DIR set "OB_EDGE_DIR=%CD%\edgecloud-data\edge"
if not defined OB_CLOUD_DIR set "OB_CLOUD_DIR=%CD%\edgecloud-data\cloud"
if not defined OB_KEEP_HOURS set "OB_KEEP_HOURS=24"
if not defined OB_BLOCK_SECONDS set "OB_BLOCK_SECONDS=30"
if not defined OB_QUOTA_MIB set "OB_QUOTA_MIB=512"
if not defined OB_ZLIB_LEVEL set "OB_ZLIB_LEVEL=3"
set "OB_CHECK=0"
if /i "%~1"=="--check" set "OB_CHECK=1"
echo OrangeBee Industrial AI OS - Edge + Cloud - local demo
echo Use Exit Service in the dashboard to close this session.
powershell.exe -NoProfile -NonInteractive -Command ^
 "$ErrorActionPreference='Stop'; $app=Join-Path (Get-Location) 'OrangeBee.exe'; if(!(Test-Path -LiteralPath $app)){$app=Join-Path (Get-Location) 'target\release\orangebee-live.exe'};" ^
 "$base='http://127.0.0.1:'+([int]$env:OB_PORT);$env:OB_SYNC_TOKEN=[guid]::NewGuid().ToString('N');$edge=$null;$cloud=$null;try {" ^
 "$cloud=Start-Process -FilePath $app -ArgumentList '--cloud' -WindowStyle Hidden -PassThru; Start-Sleep -Milliseconds 500; if($cloud.HasExited){throw 'Check receiver port, data directory and existing sessions.'};" ^
 "$edge=Start-Process -FilePath $app -WindowStyle Hidden -PassThru;$ready=$false; for($i=0;$i -lt 60;$i++){if($edge.HasExited -or $cloud.HasExited){throw 'Check ports, configuration and existing sessions.'};try{$ready=(Invoke-WebRequest -UseBasicParsing -Uri ($base+'/') -TimeoutSec 1).Content.Contains('storage9')}catch{};if($ready){break}; Start-Sleep -Milliseconds 200};" ^
 "if(!$ready -or $edge.HasExited){throw 'Edge startup failed.'};$url=$base+'/#storage';Write-Host $url; if($env:OB_CHECK -eq '1'){$headers=@{Origin=$base;'X-Edge-Request'='manual'};$null=Invoke-RestMethod -Uri ($base+'/exit') -Headers $headers -Method Post -ContentType 'application/json' -Body (@{confirm=$true}|ConvertTo-Json -Compress)}else{Start-Process -FilePath $url};$edge.WaitForExit();" ^
 "}finally{if($null -ne $edge -and !$edge.HasExited){$edge.Kill()};if($null -ne $cloud -and !$cloud.HasExited){$cloud.Kill()}}"
if errorlevel 1 (
  echo OrangeBee could not start. Check the port numbers and the extracted folder.
  if "%OB_CHECK%"=="0" pause
  exit /b 1
)
exit /b 0
