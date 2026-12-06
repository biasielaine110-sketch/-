@echo off
chcp 65001 >nul
title 视频转码服务 (HEVC/ProRes -> H.264)
cd /d "%~dp0"

echo.
echo  本机视频转码服务
echo  --------------------------------
echo  端点：http://127.0.0.1:17400/health
echo  关闭这个窗口即停止服务
echo.

node server.mjs
pause
