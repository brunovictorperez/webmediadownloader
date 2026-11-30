@echo off
cd /d "%~dp0"
echo Iniciando MediaDrop...
start "" http://localhost:3000
node server.js
pause
