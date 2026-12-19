@echo off
setlocal EnableExtensions DisableDelayedExpansion
title World Saves
set "CHECK=process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)"
set "FOUND="

set "NODE_EXE="
for %%I in (node.exe) do set "NODE_EXE=%%~$PATH:I"
if not defined NODE_EXE goto installed
set "FOUND=1"
"%NODE_EXE%" -e "%CHECK%" 2>nul
if "%errorlevel%"=="0" goto run

:installed
set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not exist "%NODE_EXE%" goto missing
set "FOUND=1"
"%NODE_EXE%" -e "%CHECK%" 2>nul
if "%errorlevel%"=="0" goto run

:missing
echo.
if defined FOUND echo   Node.js on this computer is too old. World Saves needs version 20 or newer.
if not defined FOUND echo   World Saves needs Node.js 20 or newer, and it is not installed.
echo   Install the LTS version from https://nodejs.org and start this file again.
echo.
if defined FOUND echo   Node.js na tym komputerze jest za stary. World Saves wymaga wersji 20 lub nowszej.
if not defined FOUND echo   World Saves wymaga Node.js 20 lub nowszego, a nie jest zainstalowany.
echo   Zainstaluj wersje LTS ze strony https://nodejs.org i uruchom ten plik ponownie.
echo.
pause
exit /b 1

:run
"%NODE_EXE%" "%~dp0worldSaves.js" ui
if "%errorlevel%"=="0" exit /b 0
echo.
pause
exit /b 1
