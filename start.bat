@echo off
cd /d "%~dp0"
start "" http://localhost:4100
node --disable-warning=ExperimentalWarning server.js
pause
