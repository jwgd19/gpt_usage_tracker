@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -NonInteractive -Command "Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList '--no-warnings','tracker.mjs','run' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden -RedirectStandardError 'service-error.log'"
timeout /t 4 /nobreak >nul
node --no-warnings tracker.mjs status
pause
