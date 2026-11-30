@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist "%~dp0dist\GeekToolbox.exe" (
  start "" "%~dp0dist\GeekToolbox.exe"
) else (
  start "" "%~dp0dist\极客工具箱.exe"
)
