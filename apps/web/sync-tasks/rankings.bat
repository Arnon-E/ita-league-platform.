@echo off
rem Player rankings (men and women).
call "%~dp0_common.bat"
echo ===== %date% %time% rankings ===== >> %SYNC_LOG%
node scripts\loglig-sync\rankings.mjs --push --url %SYNC_URL% >> %SYNC_LOG% 2>&1
