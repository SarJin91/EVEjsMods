@echo off
setlocal
node "%~dp0test\run.js" || exit /b 1
set "PYTHON=%~dp0..\..\_local\customTypes-client\python\venv\Scripts\python.exe"
if not exist "%PYTHON%" set "PYTHON=%~dp0..\..\tools\.elysian-suite\venv\Scripts\python.exe"
"%PYTHON%" -B "%~dp0test_launcher_helper.py"
exit /b %errorlevel%
