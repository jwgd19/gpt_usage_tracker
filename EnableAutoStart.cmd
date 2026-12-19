@echo off
cd /d "%~dp0"
node --no-warnings tracker.mjs autostart enable
pause
