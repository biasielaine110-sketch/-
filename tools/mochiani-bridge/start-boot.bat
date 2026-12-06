@echo off
chcp 936 >nul
setlocal
cd /d "%~dp0"

rem ---------------------------------------------------------------
rem 登录自启入口（Startup\MochiAni-Bridge.bat 调这个）。
rem 与 start-guard.bat 的区别：不 pause，输出全部落 .guard\guard-boot.log，
rem 这样「桥又没了」时能查到是 node 没找到、桥崩了，还是窗口被关了。
rem ---------------------------------------------------------------

if not exist ".guard" mkdir ".guard"

set "NODE_EXE="
where node >nul 2>nul && set "NODE_EXE=node.exe"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LocalAppData%\Programs\nodejs\node.exe" set "NODE_EXE=%LocalAppData%\Programs\nodejs\node.exe"
if not defined NODE_EXE if exist "C:\Users\zhangbiwen\.workbuddy\binaries\node\versions\22.22.2-3\node.exe" set "NODE_EXE=C:\Users\zhangbiwen\.workbuddy\binaries\node\versions\22.22.2-3\node.exe"

if not defined NODE_EXE (
    echo [%date% %time%] [boot] 找不到 node.exe，桥未启动 >> ".guard\guard-boot.log"
    exit /b 1
)

echo [%date% %time%] [boot] start guard via %NODE_EXE% >> ".guard\guard-boot.log"
"%NODE_EXE%" bridge-guard.cjs >> ".guard\guard-boot.log" 2>&1
echo [%date% %time%] [boot] guard exited code=%errorlevel% >> ".guard\guard-boot.log"
exit /b 0
