@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"

set "LATEST="
for /f "delims=" %%F in ('dir /b /a-d /o-d "%~dp0logs\plex-organizer-*-apply.csv" 2^>nul') do (
  if not defined LATEST set "LATEST=%~dp0logs\%%F"
)

if not defined LATEST (
  echo Nenasiel sa ziadny apply log v priecinku logs.
  pause
  exit /b 1
)

echo ============================================================
echo POZOR: Vratia sa presuny z najnovsieho apply logu:
echo !LATEST!
echo ============================================================
echo.
set /p CONFIRM=Pre pokracovanie napis presne UNDO: 
if /I not "!CONFIRM!"=="UNDO" (
  echo Zrusene.
  pause
  exit /b 1
)

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass ^
  -File "%~dp0undo-from-log.ps1" ^
  -LogPath "!LATEST!" ^
  -Apply

echo.
pause
