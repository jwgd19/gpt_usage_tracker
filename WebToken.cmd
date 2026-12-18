@echo off
cd /d "%~dp0"
node --no-warnings tracker.mjs web-token
pause
