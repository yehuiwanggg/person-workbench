@echo off
setlocal
cd /d "%~dp0"

rem 链接插件 -> 构建 -> 生产形态启动，逻辑都在 scripts\start-app.mjs。
rem 保留控制台窗口，构建或启动失败时能直接看到原因。
node "scripts\start-app.mjs"
if errorlevel 1 (
  echo.
  echo Start failed. See the output above.
  pause
)