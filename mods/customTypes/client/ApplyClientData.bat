@echo off
setlocal
set "SELF=%~nx0"
set "DBLCLICK="
if "%~1"=="" call :detect_double_click
if defined DBLCLICK goto :guided
set "PY=%CUSTOMTYPES_PYTHON%"
if "%PY%"=="" set "PY=%~dp0..\..\..\tools\.elysian-suite\venv\Scripts\python.exe"
if exist "%PY%" goto :have_python
echo Python 3.11+ with Pillow not found: "%PY%"
echo Set CUSTOMTYPES_PYTHON, or start tools\Launch-Elysian-Tools.bat once to create that venv.
exit /b 1
:have_python
if "%~1"=="" goto :usage
"%PY%" -B "%~dp0apply_client_data.py" %*
exit /b %errorlevel%

:usage
echo ApplyClientData.bat is a command-line tool: open cmd in this folder and run it with a command.
echo.
echo Usage: ApplyClientData.bat ^<command^> [options]
echo   plan      build and check the client data, change nothing in the client
echo   apply     apply the client data to the EVE client
echo   status    show what is applied
echo   rollback  restore the client files from the backup
echo   profile   create a profile for a new client build
echo.
echo Example:
echo   ApplyClientData.bat apply --client "C:\path\to\EVE"
echo.
echo Close the EVE client and the launcher first.
echo Needs Python 3.11+ with Pillow and Python 2.7 for the client loaders; see README.md in this folder.
exit /b 1

:guided
set "ROOT=%~dp0..\..\.."
set "CLIENT_CONFIG=%ROOT%\tools\ClientSETUP\scripts\EvEJSConfig.bat"
set "EVEJS_CLIENT_PATH="
if exist "%CLIENT_CONFIG%" call "%CLIENT_CONFIG%"
if defined EVEJS_CLIENT_PATH goto :guided_python
echo The EVE client folder is not configured.
echo Run EveJS Client Setup first, or run: ApplyClientData.bat apply --client "<EVE folder>"
pause
exit /b 1

:guided_python
echo EVE client: "%EVEJS_CLIENT_PATH%"
set "PY=%CUSTOMTYPES_PYTHON%"
if "%PY%"=="" set "PY=%ROOT%\tools\.elysian-suite\venv\Scripts\python.exe"
set "PY27=%EVEJS_CLIENT_PYTHON27%"
if "%PY27%"=="" set "PY27=%ROOT%\tools\.elysian-suite\runtime\python27\python.exe"
if exist "%PY%" if exist "%PY27%" goto :guided_apply
echo The Python tools for the client data are not installed yet.
choice /c YN /n /m "Install the Python tools now (several minutes, needs internet)? [Y/N] "
if errorlevel 2 goto :guided_no_python
if not errorlevel 1 goto :guided_no_python
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\tools\ElysianToolSuite\Bootstrap.ps1" -Tool ItemForge -NoLaunch
if errorlevel 1 goto :guided_bootstrap_failed
if exist "%PY%" if exist "%PY27%" goto :guided_apply
:guided_bootstrap_failed
echo.
echo Failed: the Python tools could not be installed; see the messages above.
pause
exit /b 1

:guided_no_python
echo.
echo Failed: the Python tools are not installed. Double-click this file again to install them.
pause
exit /b 1

:guided_apply
set "LOG=%TEMP%\customTypes-apply-%RANDOM%%RANDOM%.log"
"%PY%" -B "%~dp0apply_client_data.py" status --verdict --client "%EVEJS_CLIENT_PATH%" 2>"%LOG%"
set "RC=%errorlevel%"
if "%RC%"=="0" goto :guided_nothing_to_do
if "%RC%"=="4" goto :guided_launcher
if "%RC%"=="5" goto :guided_check_failed
if not "%RC%"=="3" goto :guided_result
if exist "%LOG%" type "%LOG%"
echo.
echo Close the EVE client and the launcher before continuing.
"%PY%" -B "%~dp0apply_client_data.py" apply --client "%EVEJS_CLIENT_PATH%" 2>"%LOG%"
set "RC=%errorlevel%"
:guided_result
set "LAST="
if exist "%LOG%" type "%LOG%"
if exist "%LOG%" for /f "usebackq delims=" %%L in ("%LOG%") do set "LAST=%%L"
if exist "%LOG%" del "%LOG%"
echo.
if "%RC%"=="0" goto :guided_done
if not defined LAST set "LAST=the tool exited with code %RC%"
setlocal EnableDelayedExpansion
echo Failed: !LAST!
endlocal
pause
exit /b %RC%

:guided_done
echo Done: custom item data applied. Start the game.
pause
exit /b 0

:guided_nothing_to_do
if exist "%LOG%" del "%LOG%"
echo.
echo Done: nothing to do.
pause
exit /b 0

:guided_launcher
if exist "%LOG%" del "%LOG%"
pause
exit /b 0

:guided_check_failed
if exist "%LOG%" type "%LOG%"
if exist "%LOG%" del "%LOG%"
echo.
echo Failed: see above.
pause
exit /b 1

:detect_double_click
setlocal EnableDelayedExpansion
set "CL=!CMDCMDLINE!"
set "HIT="
if /i not "!CL:/c=!"=="!CL!" if /i not "!CL:%SELF%=!"=="!CL!" set "HIT=1"
endlocal & set "DBLCLICK=%HIT%"
exit /b 0
