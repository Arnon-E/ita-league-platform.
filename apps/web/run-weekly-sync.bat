@echo off
rem Weekly refresh of the ITA data on the live site (Sunday 05:30, see install-weekly-sync.bat): runs every step of sync-tasks\ one after another.
rem Each step is a script of its own: sync-tasks\rankings.bat, competitions.bat, dedupe.bat, players.bat, leagues.bat, app-data.bat, regulations.bat, abroad.bat
rem (sync-tasks\run.bat rankings abroad runs just those). Output goes to .loglig-dump\sync-tasks.log
call "%~dp0sync-tasks\all.bat"
