@echo off
chcp 65001 >nul
setlocal

echo ==========================================
echo   FocHost 上位机 - 编译脚本 (MSVC)
echo ==========================================
echo.

rem ---- 1. 动态查找 Visual Studio 并加载 x64 环境 ----
for /f "usebackq tokens=*" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VSPATH=%%i"
if not defined VSPATH (
  echo [错误] 未找到 Visual Studio C++ 工具链，请安装「使用 C++ 的桌面开发」工作负载。
  pause
  exit /b 1
)
call "%VSPATH%\VC\Auxiliary\Build\vcvars64.bat" >nul

rem ---- 2. Rust 工具链（放在工程上级目录）----
set "ROOT=%~dp0.."
set "RUSTUP_HOME=%ROOT%\.rustup-gnu"
set "CARGO_HOME=%ROOT%\.cargo-gnu"
set "PATH=%RUSTUP_HOME%\toolchains\stable-x86_64-pc-windows-msvc\bin;%PATH%"

cd /d "%~dp0"

echo 正在编译 Release 版本（首次约需 5-10 分钟）...
cargo build --release
if errorlevel 1 (
  echo.
  echo [错误] 编译失败，请查看上方错误信息。
  pause
  exit /b 1
)

echo.
echo 编译完成：%~dp0target\release\foc-host.exe
echo.
pause
