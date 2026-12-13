# Registers the agy quota native-messaging host for the current user.
# Usage: powershell -ExecutionPolicy Bypass -File native\install.ps1 [-ExtensionIds id1,id2]
# Pass the id of an unpacked copy (see chrome://extensions) in addition to the store one.
param([string[]]$ExtensionIds = @())
$name = "com.aicurrentusage.agy_quota"
$ids = @("ofkhipfajnedeadhfjhdlaeonhfmbdhe") + $ExtensionIds | Select-Object -Unique
$manifestPath = Join-Path $PSScriptRoot "$name.json"
[ordered]@{
  name = $name
  description = "AI usage monitor: Antigravity quota"
  path = (Join-Path $PSScriptRoot "agy_quota_host.bat")
  type = "stdio"
  allowed_origins = @($ids | ForEach-Object { "chrome-extension://$_/" })
} | ConvertTo-Json | ForEach-Object { [IO.File]::WriteAllText($manifestPath, $_) }  # no BOM
# Chrome, Chromium-based forks that read Chrome's key (e.g. Cent Browser), and Edge.
foreach ($root in "Google\Chrome", "Chromium", "CentBrowser", "Microsoft\Edge") {
  $key = "HKCU:\Software\$root\NativeMessagingHosts\$name"
  New-Item -Path $key -Force | Out-Null
  Set-Item -Path $key -Value $manifestPath
}
Write-Host "Registered $name -> $manifestPath for: $($ids -join ', ')"
