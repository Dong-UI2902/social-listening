# Khởi động Radar và ngrok chạy ngầm. Chạy lại nhiều lần cũng không sao: cái nào đang chạy thì bỏ qua.
# Dùng tay: powershell -ExecutionPolicy Bypass -File scripts\start-radar.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$logs = Join-Path $root 'data\logs'
New-Item -ItemType Directory -Force $logs | Out-Null

function Get-EnvValue([string]$name) {
  $file = Join-Path $root '.env'
  if (-not (Test-Path $file)) { return $null }
  $line = Get-Content $file | Where-Object { $_ -match "^$name=" } | Select-Object -First 1
  if ($line) { return ($line -split '=', 2)[1].Trim() }
  return $null
}

function Write-Log([string]$msg) {
  Add-Content -Path (Join-Path $logs 'startup.log') -Value ("{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg) -Encoding utf8
}

$domain = Get-EnvValue 'NGROK_DOMAIN'
$node = (Get-Command node -ErrorAction Stop).Source

# 1. Radar (dashboard + API + connector cho Muse) ở http://127.0.0.1:8787
$radarUp = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue
if ($radarUp) {
  Write-Log 'Radar đã chạy sẵn, bỏ qua.'
} else {
  Write-Log 'Dựng giao diện...'
  # Chạy qua cmd: npm in "npm notice" ra stderr, PowerShell 5.1 sẽ coi đó là lỗi và dừng script.
  & cmd.exe /c "npm run build > `"$(Join-Path $logs 'build.log')`" 2>&1"
  if ($LASTEXITCODE -ne 0) { Write-Log 'Dựng giao diện lỗi, dùng bản dựng cũ (xem data\logs\build.log).' }
  if ($domain) { $env:PUBLIC_BASE_URL = "https://$domain" }
  Start-Process -FilePath $node -ArgumentList '--disable-warning=ExperimentalWarning', 'server/index.ts' `
    -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $logs 'server.log') -RedirectStandardError (Join-Path $logs 'server-error.log')
  Write-Log 'Đã khởi động Radar.'
}

# 2. ngrok: đường từ internet vào /mcp, địa chỉ cố định
if (-not $domain) {
  Write-Log 'Chưa có NGROK_DOMAIN trong .env, bỏ qua ngrok.'
} elseif (Get-Process ngrok -ErrorAction SilentlyContinue) {
  Write-Log 'ngrok đã chạy sẵn, bỏ qua.'
} else {
  $ngrok = (Get-Command ngrok -ErrorAction SilentlyContinue).Source
  if (-not $ngrok) {
    $ngrok = (Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages') -Filter ngrok.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
  }
  if (-not $ngrok) { Write-Log 'Không tìm thấy ngrok.exe.'; return }
  Start-Process -FilePath $ngrok -ArgumentList 'http', '8787', "--url=https://$domain", '--log', 'stdout' `
    -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $logs 'ngrok.log') -RedirectStandardError (Join-Path $logs 'ngrok-error.log')
  Write-Log "Đã khởi động ngrok cho https://$domain"
}
