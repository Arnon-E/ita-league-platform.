@echo off
rem Registered players of the competitions (rosters) and player photos (300 a run).
call "%~dp0_common.bat"
echo ===== %date% %time% players ===== >> %SYNC_LOG%
node scripts\loglig-sync\rosters.mjs --push --url %SYNC_URL% >> %SYNC_LOG% 2>&1
node scripts\loglig-sync\photos.mjs --push --limit 300 --url %SYNC_URL% >> %SYNC_LOG% 2>&1
