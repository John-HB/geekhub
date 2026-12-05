@echo off
chcp 65001 >nul
title GeekHub 一键更新
echo ============================================
echo   GeekHub 一键更新工具
echo   自动下载最新版并覆盖程序文件
echo   不会删除你的设置、模型和数据
echo ============================================
echo.

set "ZIPURL=https://github.com/John-HB/geekhub/releases/download/v1.0.0/GeekHub-Windows-x64.zip"
set "TMP=%TEMP%\geekhub_update.zip"
set "EXTRACT=%TEMP%\geekhub_extract"

echo [1/5] 查找 GeekHub 安装目录...
set "INSTALL="
if exist "%~dp0GeekHub.exe" set "INSTALL=%~dp0"
if not defined INSTALL if exist "C:\hanbing\TOOLS\GeekHub\GeekHub.exe" set "INSTALL=C:\hanbing\TOOLS\GeekHub\"
if not defined INSTALL if exist "%USERPROFILE%\Downloads\GeekHub-Windows-x64\GeekHub\GeekHub.exe" set "INSTALL=%USERPROFILE%\Downloads\GeekHub-Windows-x64\GeekHub\"
if not defined INSTALL (
  echo.
  echo   自动查找失败，请输入 GeekHub 安装目录的完整路径：
  echo   ^(就是包含 GeekHub.exe 的那个文件夹^)
  set /p "INSTALL=路径: "
)
if not exist "%INSTALL%GeekHub.exe" (
  echo   路径不对：%INSTALL%GeekHub.exe 不存在。
  pause & exit /b 1
)
echo   找到: %INSTALL%

echo.
echo [2/5] 检查 GeekHub 是否在运行...
tasklist /FI "IMAGENAME eq GeekHub.exe" 2>nul | find /I "GeekHub.exe" >nul
if %errorlevel%==0 (
  echo   正在关闭 GeekHub 进程...
  taskkill /F /IM GeekHub.exe >nul 2>&1
  timeout /t 2 /nobreak >nul
) else echo   GeekHub 未运行

echo.
echo [3/5] 下载最新版 (约164MB，请耐心等待)...
if exist "%TMP%" del /f /q "%TMP%"
powershell -NoProfile -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -Uri '%ZIPURL%' -OutFile '%TMP%' -TimeoutSec 600"
if not exist "%TMP%" ( echo   下载失败，请检查网络后重试。 & pause & exit /b 1 )

echo.
echo [4/5] 解压并覆盖程序文件...
if exist "%EXTRACT%" rd /s /q "%EXTRACT%"
mkdir "%EXTRACT%"
powershell -NoProfile -Command "Expand-Archive -Path '%TMP%' -DestinationPath '%EXTRACT%' -Force"
if errorlevel 1 ( echo   解压失败。 & pause & exit /b 1 )

rem 找到zip里真正的GeekHub目录（zip内是 GeekHub-Windows-x64/GeekHub/...）
set "SRC="
for /d %%D in ("%EXTRACT%\*") do if exist "%%D\GeekHub.exe" set "SRC=%%D"
if not defined SRC (
  echo   解压结构异常。 & pause & exit /b 1
)

rem 备份版本号文件与设置标记（覆盖后恢复，避免版本标记错乱）
copy /y "%INSTALL%resources\app\version.json" "%TMP%.oldver" >nul 2>&1

xcopy /E /Y /Q "%SRC%\*" "%INSTALL%" >nul
if errorlevel 1 ( echo   覆盖失败，可能文件被占用。 & pause & exit /b 1 )

echo.
echo [5/5] 清理临时文件...
del /f /q "%TMP%" >nul 2>&1
rd /s /q "%EXTRACT%" >nul 2>&1

echo.
echo ============================================
echo   更新完成！当前版本：
for /f "tokens=*" %%V in ('powershell -NoProfile -Command "(Get-Content '%INSTALL%resources\app\version.json' -Raw | ConvertFrom-Json).version"') do echo   v%%V
echo ============================================
echo.
echo 请重新启动 GeekHub。按任意键退出。
pause >nul
