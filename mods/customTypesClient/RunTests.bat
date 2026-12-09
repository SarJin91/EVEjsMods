@echo off
setlocal
node "%~dp0test\run.js" || exit /b 1
"%~dp0..\..\tools\.elysian-suite\venv\Scripts\python.exe" -B "%~dp0test_launcher_helper.py"
exit /b %errorlevel%
