@echo off
rem Runs the named steps in order:  sync-tasks\run.bat rankings leagues
rem Steps: rankings competitions dedupe players leagues app-data regulations abroad   (no name = all of them)
if "%~1"=="" (call "%~dp0all.bat" & exit /b)
:next
if "%~1"=="" exit /b
call "%~dp0%~1.bat"
shift
goto next
