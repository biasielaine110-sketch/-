@echo off
chcp 65001 >nul
setlocal
title MochiAni Bridge Guard (开一次就一直可用)
cd /d "%~dp0"

REM 一条命令搞定三件事：桥进程在不在、Funnel 路由在不在、公网能不能访问。
REM 关掉这个窗口 = 全停（桥也会一起结束）。

if not exist "%~dp0remote.env" (
    echo [ERROR] 缺 remote.env -- 把 remote.env.example 复制成 remote.env 再填令牌。
    pause
    exit /b 1
)

set "NODE_EXE="
where node >nul 2>nul
if not errorlevel 1 set "NODE_EXE=node.exe"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LocalAppData%\Programs\nodejs\node.exe" set "NODE_EXE=%LocalAppData%\Programs\nodejs\node.exe"

if not defined NODE_EXE (
    echo [ERROR] 没找到 Node.js。装一个 LTS 版再跑。
    pause
    exit /b 1
)

for /f "usebackq eol=# tokens=1,* delims==" %%a in ("%~dp0remote.env") do set "%%a=%%b"
if not defined MOCHIANI_BRIDGE_PORT set "MOCHIANI_BRIDGE_PORT=17399"

echo.
echo ============================================================
echo   MochiAni 桥守护已启动，每 30 秒自检一次
echo.
echo   手机/别的设备在画布节点里填这一行：
echo   https://wb2api.tailb5bc86.ts.net/mochiani/?token=%MOCHIANI_BRIDGE_TOKEN%
echo.
echo   本机浏览器（最快）：http://127.0.0.1:%MOCHIANI_BRIDGE_PORT%
echo.
echo   关掉此窗口 = 全部停止。最小化它，别关。
echo ============================================================
echo.

"%NODE_EXE%" bridge-guard.cjs

echo.
echo [guard] 已退出。
pause
