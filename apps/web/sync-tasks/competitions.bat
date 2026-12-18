@echo off
rem Competitions: new, upcoming and the last 21 days (the draw of every one is read: the heaviest step on Loglig). A draw page that failed is tried again, up to 3 passes 10 minutes apart.
rem Pass a number of days to read further back:  competitions.bat 60
call "%~dp0_common.bat"
set "DAYS=%~1"
if "%DAYS%"=="" set "DAYS=21"
echo ===== %date% %time% competitions ===== >> %SYNC_LOG%
set PASS=1
:comp
node scripts\loglig-sync\competitions.mjs --list all --all --recent %DAYS% --push --url %SYNC_URL% > .loglig-dump\competitions-run.log 2>&1
type .loglig-dump\competitions-run.log >> %SYNC_LOG%
findstr /c:"DRAW PAGE FAILED" .loglig-dump\competitions-run.log >nul
if errorlevel 1 goto done
if %PASS% GEQ 3 goto done
set /a PASS=%PASS%+1
echo !! draw pages failed, the competitions run again in 10 minutes (pass %PASS% of 3) >> %SYNC_LOG%
ping -n 601 127.0.0.1 >nul
goto comp
:done
