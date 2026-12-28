@echo off
setlocal
for %%I in ("%~dp0.") do set "APP_DIR=%%~fI"
set "LOCAL_ELECTRON=%APP_DIR%\node_modules\electron\dist\electron.exe"
set "PARENT_ELECTRON=%APP_DIR%\..\node_modules\electron\dist\electron.exe"

if exist "%LOCAL_ELECTRON%" (
  start "" "%LOCAL_ELECTRON%" "%APP_DIR%"
  exit /b 0
)

if exist "%PARENT_ELECTRON%" (
  start "" "%PARENT_ELECTRON%" "%APP_DIR%"
  exit /b 0
)

echo Electron not found. Run "npm install" in this folder first.
echo Or simply open "%APP_DIR%\index.html" in your browser.
pause
