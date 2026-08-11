@echo off
setlocal
cd /d "%~dp0"

echo ============================================================
echo POZOR: Tento rezim bude realne presuvat a premenovavat subory.
echo Najprv by si mal mat skontrolovany preview CSV report a zalohu.
echo ============================================================
echo.
set /p CONFIRM=Pre pokracovanie napis presne APPLY: 
if /I not "%CONFIRM%"=="APPLY" (
  echo Zrusene.
  pause
  exit /b 1
)

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass ^
  -File "%~dp0plex-media-organizer.ps1" ^
  -ConfigPath "%~dp0organizer.config.json" ^
  -Apply

echo.
pause
