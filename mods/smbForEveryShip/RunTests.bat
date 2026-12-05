@echo off
setlocal
node "%~dp0test\run.js" %*
exit /b %errorlevel%
