@echo off
chcp 65001 >nul
setlocal

cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo [错误] 未找到 Python。请先安装 Python 3.x 并勾选 "Add to PATH"。
  echo https://www.python.org/downloads/
  pause
  exit /b 1
)

echo ------------------------------------------------------
echo  Serial Console for STM32F407 - 上位机
echo ------------------------------------------------------
echo.

echo [1/2] 启动本地 HTTP 服务器 (port 5173) ...
start "serial-host-server" /min python -m http.server 5173
if errorlevel 1 (
  echo [错误] 启动服务器失败。请检查端口 5173 是否被占用。
  pause
  exit /b 1
)

echo [2/2] 等待服务就绪 ...
timeout /t 3 /nobreak >nul

start "" "http://localhost:5173/"

echo.
echo 完成！浏览器应已自动打开。
echo 关闭本窗口不会停止服务器；需要停止时，关闭标题为 serial-host-server 的最小化窗口，或运行 kill-server.bat。
echo.
pause
endlocal
