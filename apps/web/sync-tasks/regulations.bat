@echo off
rem Competition regulations from ita.co.il.
call "%~dp0_common.bat"
echo ===== %date% %time% regulations ===== >> %SYNC_LOG%
node scripts\loglig-sync\regulations.mjs --push --url %SYNC_URL% >> %SYNC_LOG% 2>&1
