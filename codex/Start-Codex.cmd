@echo off
setlocal
set "HANDOFF_SCRIPT_DIR=%~dp0"
set "HANDOFF_ACTION=terminal"
if /I "%~1"=="status" set "HANDOFF_ACTION=status"
if /I "%~1"=="install" set "HANDOFF_ACTION=install"
if /I "%~1"=="uninstall" set "HANDOFF_ACTION=uninstall"
if /I "%HANDOFF_ACTION%"=="terminal" if not "%~1"=="" exit /b 2
powershell.exe -NoLogo -NoProfile -Command "$ErrorActionPreference='Stop'; $base=(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1 -ExpandProperty InstallLocation); if ($base) { $env:CODEX_APP_RUNTIME_CLI_PATH=Join-Path $base 'app/resources/codex.exe'; $env:CODEX_MCP_NODE_PATH=Join-Path $base 'app/resources/cua_node/bin/node.exe' }; if (-not $env:CODEX_MCP_NODE_PATH -or -not (Test-Path -LiteralPath $env:CODEX_MCP_NODE_PATH)) { $env:CODEX_MCP_NODE_PATH=(Get-Command -Name node.exe -CommandType Application).Source }; if ($env:HANDOFF_ACTION -eq 'terminal') { if ($pwd.Path.TrimEnd([char]92) -eq $env:HANDOFF_SCRIPT_DIR.TrimEnd([char]92)) { Set-Location -LiteralPath (Split-Path -Parent $pwd.Path) }; & $env:CODEX_MCP_NODE_PATH (Join-Path $env:HANDOFF_SCRIPT_DIR 'terminal.mjs') } else { & $env:CODEX_MCP_NODE_PATH (Join-Path $env:HANDOFF_SCRIPT_DIR 'manage.mjs') $env:HANDOFF_ACTION }; exit $LASTEXITCODE"
set "result=%ERRORLEVEL%"
if not "%result%"=="0" pause
exit /b %result%
