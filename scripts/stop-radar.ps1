# Dừng Radar và ngrok đang chạy ngầm.
# powershell -ExecutionPolicy Bypass -File scripts\stop-radar.ps1
$ids = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique
foreach ($id in $ids) {
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
  if ($p.CommandLine -match 'server[\\/]index\.ts') {
    Stop-Process -Id $id -Force -Confirm:$false
    Write-Output "Đã dừng Radar (pid $id)."
  } else {
    Write-Output "Cổng 8787 đang do chương trình khác giữ (pid $id), không đụng tới."
  }
}
Get-Process ngrok -ErrorAction SilentlyContinue | ForEach-Object {
  Stop-Process -Id $_.Id -Force -Confirm:$false
  Write-Output "Đã dừng ngrok (pid $($_.Id))."
}
