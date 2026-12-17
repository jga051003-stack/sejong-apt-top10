@echo off
chcp 65001 >nul
cd /d "%~dp0"
node build.js || goto :end
git add docs && git commit -m "data update" && git push
:end
pause
