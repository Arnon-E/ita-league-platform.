@echo off
rem Shared setup of the sync-tasks scripts: the site (the live one unless SYNC_URL is set) and the log (.loglig-dump\sync-tasks.log).
rem Every task script calls this, then runs one step. Run any of them alone, e.g.  sync-tasks\rankings.bat   (SYNC_URL=https://... to aim at another site).
cd /d "%~dp0.."
if not exist .loglig-dump mkdir .loglig-dump
if "%SYNC_URL%"=="" set "SYNC_URL=https://ita-league-platform-jpgi.vercel.app"
set "SYNC_LOG=.loglig-dump\sync-tasks.log"
