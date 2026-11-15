@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   === Gitee release credentials (saved ONLY to local .gitee.json) ===
echo.
echo   Username is NOT needed: just press Enter, we detect it from the token.
echo   Token = the 32-char string shown ONCE when you created the private token.
echo   (Not the words "private token", not "user_info projects", not the date.)
echo.
set "GUSER="
set /p "GUSER=Gitee username (optional, press Enter to skip): "
set "GTOKEN="
set /p "GTOKEN=Paste Gitee private token: "
echo.
node build\setup-gitee.js "%GUSER%" "%GTOKEN%"
echo.
pause
