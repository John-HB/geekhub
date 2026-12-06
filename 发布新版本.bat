@echo off
chcp 65001 >nul
title GeekHub 一键发版（两台机器通用）
setlocal enabledelayedexpansion

echo ============================================
echo   GeekHub 一键发版脚本
echo   自动完成：版本升级 + CHANGELOG + HUB_COMMIT + 推送
echo ============================================
echo.

cd /d "%~dp0github-release"
if not exist ".git" (
  echo 错误：找不到 github-release 仓库。请把本脚本放在工作区根目录。
  pause & exit /b 1
)
cd /d "%~dp0"
set "HELPER=%~dp0_发版助手.py"

echo [1/7] 检查分支...
for /f "tokens=*" %%B in ('git -C github-release branch --show-current') do set "CURBR=%%B"
echo   当前分支: !CURBR!
if not "!CURBR!"=="tm-work" (
  echo   警告：当前不是 tm-work 分支。
  set /p "CONT=继续吗？[Y/N]: "
  if /I not "!CONT!"=="Y" exit /b 1
)

echo.
echo [2/7] 拉取最新代码（避免冲突）...
git -C github-release pull --rebase origin tm-work
if errorlevel 1 (
  echo   拉取失败/有冲突，请先解决冲突后再运行本脚本。
  pause & exit /b 1
)

echo.
echo [3/7] 读取当前版本并计算默认新版本...
for /f "tokens=*" %%V in ('python "%HELPER%" bump') do set "DEFV=%%V"
echo   默认新版本: !DEFV!
set /p "NEWV=输入新版本号（直接回车用 !DEFV!）: "
if "!NEWV!"=="" set "NEWV=!DEFV!"
set /p "NOTE=输入本次更新说明（一句话）: "
if "!NOTE!"=="" set "NOTE=常规更新"

echo.
echo [4/7] 修改 version.json + CHANGELOG...
python "%HELPER%" apply !NEWV! "!NOTE!"
if errorlevel 1 ( echo 修改失败 & pause & exit /b 1 )

echo.
echo [5/7] 提交功能改动 + 三件套...
git -C github-release add -A
git -C github-release commit -m "release v!NEWV!: !NOTE!"

echo.
echo [6/7] 更新 HUB_COMMIT 指向刚提交的 commit...
for /f "tokens=*" %%C in ('git -C github-release rev-parse HEAD') do set "NEWC=%%C"
python "%HELPER%" commit !NEWC!
git -C github-release add -A
git -C github-release commit -m "chore: HUB_COMMIT指向v!NEWV!"

echo.
echo [7/7] 推送到 tm-work / main / master...
git -C github-release push origin tm-work
git -C github-release push origin tm-work:main
git -C github-release push origin tm-work:master

echo.
echo ============================================
echo   发版完成！版本 v!NEWV!
echo   下一步（手动）：
echo    1. 同步源码到安装目录
echo    2. 打包 github-dist\GeekHub-Windows-x64.zip
echo    3. 上传 Release（见 双机协同开发规范.md 第6节）
echo ============================================
pause
