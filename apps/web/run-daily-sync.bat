@echo off
rem Daily refresh of the ITA data on the live site: rankings, competitions (new, upcoming and recently finished), team leagues, regulations.
rem Registered with Windows Task Scheduler by install-daily-sync.bat. Output goes to .loglig-dump\daily-sync.log
cd /d "%~dp0"
if not exist .loglig-dump mkdir .loglig-dump
set URL=https://ita-league-platform-jpgi.vercel.app
echo ===== %date% %time% ===== >> .loglig-dump\daily-sync.log
node scripts\loglig-sync\rankings.mjs --push --url %URL% >> .loglig-dump\daily-sync.log 2>&1
set PASS=1
:comp
node scripts\loglig-sync\competitions.mjs --list all --all --recent 21 --push --url %URL% > .loglig-dump\competitions-run.log 2>&1
type .loglig-dump\competitions-run.log >> .loglig-dump\daily-sync.log
rem a Loglig draw page that could not be read (the site down for a moment) is tried again: up to 3 passes, 10 minutes apart
findstr /c:"DRAW PAGE FAILED" .loglig-dump\competitions-run.log >nul
if errorlevel 1 goto compdone
if %PASS% GEQ 3 goto compdone
set /a PASS=%PASS%+1
echo !! draw pages failed, the competitions run again in 10 minutes (pass %PASS% of 3) >> .loglig-dump\daily-sync.log
ping -n 601 127.0.0.1 >nul
goto comp
:compdone
node scripts\loglig-sync\dedupe.mjs --url %URL% >> .loglig-dump\daily-sync.log 2>&1
node scripts\loglig-sync\rosters.mjs --push --url %URL% >> .loglig-dump\daily-sync.log 2>&1
node scripts\loglig-sync\photos.mjs --push --limit 300 --url %URL% >> .loglig-dump\daily-sync.log 2>&1
node scripts\loglig-sync\leagues.mjs --push --url %URL% >> .loglig-dump\daily-sync.log 2>&1
node scripts\loglig-sync\app-data.mjs --push --url %URL% >> .loglig-dump\daily-sync.log 2>&1
node scripts\loglig-sync\regulations.mjs --push --url %URL% >> .loglig-dump\daily-sync.log 2>&1
node scripts\loglig-sync\abroad.mjs --days 300 --push --url %URL% >> .loglig-dump\daily-sync.log 2>&1
echo done >> .loglig-dump\daily-sync.log
