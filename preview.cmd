@echo off
setlocal
cd /d "%~dp0"

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass ^
  -File "%~dp0plex-media-organizer.ps1" ^
  -ConfigPath "%~dp0organizer.config.json"

echo.
pause
