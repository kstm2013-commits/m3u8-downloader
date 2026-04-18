@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "REPO_ROOT=%%~fI"
set "SERVER_URL=http://127.0.0.1:38491"

where node >nul 2>nul
if errorlevel 1 (
  echo 未检测到 node，请先安装 Node.js。
  echo 安装完成后重新运行本脚本。
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo npm 未安装，请先安装 Node.js 与 npm。
  echo 安装完成后重新运行本脚本。
  pause
  exit /b 1
)

cd /d "%REPO_ROOT%"
echo 项目目录: %REPO_ROOT%

node -e "const http=require('node:http'); const req=http.get('%SERVER_URL%/api/status', (res)=>process.exit(res.statusCode===200?0:1)); req.on('error', ()=>process.exit(1)); req.setTimeout(1500, ()=>{req.destroy(); process.exit(1);});" >nul 2>nul
if not errorlevel 1 (
  echo 检测到本地下载器服务已经在运行。
  echo 服务器地址: %SERVER_URL%
  pause
  exit /b 0
)

for /f %%I in ('node --version') do set "NODE_VERSION=%%I"
for /f %%I in ('npm --version') do set "NPM_VERSION=%%I"

echo 正在检查环境...
echo Node.js: %NODE_VERSION%
echo npm: %NPM_VERSION%
echo 正在启动本地下载器服务...

start "HLS Capture Downloader Server" cmd /k "cd /d ""%REPO_ROOT%"" && npm run start:downloader"

for /L %%I in (1,1,30) do (
  node -e "const http=require('node:http'); const req=http.get('%SERVER_URL%/api/status', (res)=>process.exit(res.statusCode===200?0:1)); req.on('error', ()=>process.exit(1)); req.setTimeout(1500, ()=>{req.destroy(); process.exit(1);});" >nul 2>nul
  if not errorlevel 1 (
    goto :ready
  )
  timeout /t 1 /nobreak >nul
)

echo 服务启动超时，请检查新打开的服务窗口输出。
pause
exit /b 1

:ready
echo 服务启动成功。
echo 服务器地址: %SERVER_URL%

pause
exit /b 0