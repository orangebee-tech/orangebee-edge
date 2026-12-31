@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul || exit /b 1
where cargo.exe >nul || exit /b 1
where rustc.exe >nul || exit /b 1
node build.cjs || exit /b 1
set "OB_CARGO_OFFLINE="
if /i "%~1"=="--offline" set "OB_CARGO_OFFLINE=--offline"
rustc -vV | findstr /c:"host: x86_64-pc-windows-gnu" >nul
if errorlevel 1 goto normal
for /f "delims=" %%D in ('rustc --print sysroot') do set "OB_RUST_BIN=%%D\lib\rustlib\x86_64-pc-windows-gnu\bin"
set "PATH=%PATH%;%OB_RUST_BIN%;%OB_RUST_BIN%\self-contained"
where dlltool.exe >nul || (
 echo GNU builds require compatible dlltool.exe on PATH.
 exit /b 1
)
cargo rustc --release --locked %OB_CARGO_OFFLINE% -j 3 --bin orangebee-live -- -C linker=rust-lld.exe -C linker-flavor=ld.lld
if errorlevel 1 exit /b 1
cargo rustc --release --locked %OB_CARGO_OFFLINE% -j 3 --example history -- -C linker=rust-lld.exe -C linker-flavor=ld.lld
goto finish
:normal
cargo build --release --locked %OB_CARGO_OFFLINE% -j 3 --bin orangebee-live --example history
:finish
if errorlevel 1 exit /b 1
echo Built live\target\release\orangebee-live.exe and live\target\release\examples\history.exe
