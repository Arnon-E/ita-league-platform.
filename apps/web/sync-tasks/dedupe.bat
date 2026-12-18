@echo off
rem Merges duplicate players and tournaments on the site.
call "%~dp0_common.bat"
echo ===== %date% %time% dedupe ===== >> %SYNC_LOG%
node scripts\loglig-sync\dedupe.mjs --url %SYNC_URL% >> %SYNC_LOG% 2>&1
