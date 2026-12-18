@echo off
rem Team leagues: tables and ties (one draw page per league, the heaviest step on Loglig).
call "%~dp0_common.bat"
echo ===== %date% %time% leagues ===== >> %SYNC_LOG%
node scripts\loglig-sync\leagues.mjs --push --url %SYNC_URL% >> %SYNC_LOG% 2>&1
