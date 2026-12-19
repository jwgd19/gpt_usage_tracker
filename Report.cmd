@echo off
cd /d "%~dp0"
node --no-warnings report.mjs --open
if errorlevel 1 pause
