# Đăng ký Radar tự chạy mỗi khi bạn đăng nhập Windows (Task Scheduler, chỉ cho tài khoản này).
# Cài:  powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
# Gỡ:   powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1 -Remove
param([switch]$Remove)
$name = 'Radar Doi Thu'

if ($Remove) {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  Write-Output "Đã gỡ tác vụ tự chạy '$name'."
  return
}

$start = Join-Path $PSScriptRoot 'start-radar.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$start`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$trigger.Delay = 'PT30S' # chờ 30 giây sau đăng nhập cho mạng sẵn sàng
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Output "Đã đăng ký '$name': Radar và ngrok tự chạy 30 giây sau mỗi lần đăng nhập Windows."
