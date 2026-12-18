@echo off
rem The whole refresh, one step after another (the weekly task runs this). Each step is also a script of its own in this folder:
rem   rankings, competitions [days], dedupe, players, leagues, app-data, regulations, abroad
rem To run only some:  sync-tasks\run.bat rankings abroad
call "%~dp0rankings.bat"
call "%~dp0competitions.bat"
call "%~dp0dedupe.bat"
call "%~dp0players.bat"
call "%~dp0leagues.bat"
call "%~dp0app-data.bat"
call "%~dp0regulations.bat"
call "%~dp0abroad.bat"
echo done >> .loglig-dump\sync-tasks.log
