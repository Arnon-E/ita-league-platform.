@echo off
rem Tennis Europe tournaments outside Israel, 300 days ahead.
call "%~dp0_common.bat"
echo ===== %date% %time% abroad ===== >> %SYNC_LOG%
node scripts\loglig-sync\abroad.mjs --days 300 --push --url %SYNC_URL% >> %SYNC_LOG% 2>&1
