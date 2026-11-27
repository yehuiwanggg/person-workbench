@echo off
setlocal
cd /d "%~dp0"
call npm start
if errorlevel 1 (
  echo.
  echo Start failed. See launch.log for details.
  pause
)