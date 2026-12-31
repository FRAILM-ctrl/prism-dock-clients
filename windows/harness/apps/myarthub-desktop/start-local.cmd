@echo off
if not exist "%~dp0node_modules\electron\dist\electron.exe" (
  echo The local Electron runtime is missing.
  pause
  exit /b 1
)
if not exist "%~dp0lib\main.mjs" (
  echo Build the desktop client before starting it.
  pause
  exit /b 1
)
start "" /D "%~dp0." "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
