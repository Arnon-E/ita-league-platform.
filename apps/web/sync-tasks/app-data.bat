@echo off
rem Data from the Loglig app (competition lists, ages).
call "%~dp0_common.bat"
echo ===== %date% %time% app-data ===== >> %SYNC_LOG%
node scripts\loglig-sync\app-data.mjs --push --url %SYNC_URL% >> %SYNC_LOG% 2>&1
