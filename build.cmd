@echo off
setlocal
cd /d "%~dp0"
set CGO_ENABLED=1
set "OUT=sparky.exe"
rem If sparky.exe already exists, build a new timestamped version beside it instead of overwriting it.
if exist sparky.exe call :newversion
go build -ldflags="-s -w -H windowsgui" -o "%OUT%" . || exit /b 1
echo built %OUT%
set "BIN=%USERPROFILE%\.local\bin"
if not exist "%BIN%" mkdir "%BIN%"
copy /y "%OUT%" "%BIN%\sparky.exe" >nul || (echo could not update %BIN%\sparky.exe - close Sparky Terminal and try again & exit /b 1)
echo installed %BIN%\sparky.exe
exit /b 0

:newversion
for /f %%t in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set "OUT=sparky-%%t.exe"
exit /b 0
