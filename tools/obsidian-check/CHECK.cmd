@echo off
rem Double-click: checks this plugin and, if it is there, the other ChemEdit version beside it. Changes no plugin code.
setlocal
cd /d "%~dp0"
set "NODEDIR="
where npm >nul 2>nul
if errorlevel 1 for /d %%N in ("%~dp0..\..\..\..\_Downloads\portable\node-v*") do if exist "%%~fN\npm.cmd" set "NODEDIR=%%~fN"
if defined NODEDIR set "PATH=%NODEDIR%;%PATH%"
where npm >nul 2>nul
if errorlevel 1 goto :nonode
if not exist node_modules echo First start: getting the check programs, once...
if not exist node_modules call npm install --no-audit --no-fund
if not exist node_modules goto :end
set "A=%~dp0..\.."
set "B="
if exist "%A%\..\ChemEdit Universal\manifest.json" set B="%A%\..\ChemEdit Universal"
if exist "%A%\..\obsidian-chemedit\manifest.json" set B=%B% "%A%\..\obsidian-chemedit"
if not defined B set B="%A%"
for %%P in (%B%) do if not exist "%%~fP\node_modules" call :packages "%%~fP"
node check.mjs %B% --list > report.txt 2>&1
type report.txt
echo.
echo The same text is in %~dp0report.txt
goto :end
:packages
echo Getting the packages of %~nx1, once. This can take some minutes...
pushd "%~1"
call npm ci --no-audit --no-fund
popd
exit /b
:nonode
echo Node.js was not found. Install it from https://nodejs.org and start this again.
:end
pause
