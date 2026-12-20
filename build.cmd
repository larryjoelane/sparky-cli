@echo off
setlocal
cd /d "%~dp0"
set CGO_ENABLED=1
go build -ldflags="-s -w -H windowsgui" -o sparky.exe . || exit /b 1
echo built sparky.exe
set "BIN=%USERPROFILE%\.local\bin"
if not exist "%BIN%" mkdir "%BIN%"
copy /y sparky.exe "%BIN%\sparky.exe" >nul || (echo could not update %BIN%\sparky.exe - close Sparky Terminal and try again & exit /b 1)
echo installed %BIN%\sparky.exe
