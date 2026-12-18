@echo off
rem Registers run-weekly-sync.bat to run every Sunday at 05:30 (it used to run daily, which brought a Loglig block on 2026-12-18). If the PC is asleep or off then, it runs as soon as it is back.
rem Competitions published during the week reach the site through the 10-minute sync (app-new.mjs), not through this one.
rem To remove it later:  Unregister-ScheduledTask -TaskName "ITA Loglig Sync" -Confirm:$false   (PowerShell)
powershell -NoProfile -Command "$a = New-ScheduledTaskAction -Execute '%~dp0run-weekly-sync.bat'; $t = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At 5:30am; $s = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 6); Register-ScheduledTask -TaskName 'ITA Loglig Sync' -Action $a -Trigger $t -Settings $s -Force | Out-Null; Write-Host 'Weekly sync scheduled for Sunday 05:30.'"
pause
