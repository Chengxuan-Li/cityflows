# Uploads one local folder to a NEW prefix of the R2 bucket (benchmarks), refusing a prefix that
# already holds anything. Credentials from the same env file as upload-a2.ps1, never printed.
# Usage: powershell -File upload-bench.ps1 -From <folder> -Prefix <bench/...>
param([Parameter(Mandatory)] [string]$From, [Parameter(Mandatory)] [string]$Prefix,
  [string]$EnvFile = 'E:\cl_github\cityflows-scratch\tools\rclone\r2.env')
$ErrorActionPreference = 'Stop'
if ($Prefix -notmatch '^bench/[A-Za-z0-9_./-]+$') { throw "prefix must start with bench/" }
foreach ($line in Get-Content $EnvFile) {
  if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$') { Set-Item "env:$($Matches[1])" $Matches[2] }
}
$rclone = 'E:\cl_github\cityflows-scratch\tools\rclone\rclone-v1.76.1-windows-amd64\rclone.exe'
$env:RCLONE_CONFIG = 'E:\cl_github\cityflows-scratch\tools\rclone\empty.conf'
$dest = "r2:$($env:R2_BUCKET)/$Prefix"
$there = & $rclone lsf $dest --max-depth 1 2>$null
if ($there) { throw "$Prefix already holds files; nothing uploaded" }
& $rclone copy $From $dest --transfers 16 --checkers 16 --stats 30s --stats-one-line --header-upload 'Cache-Control: no-store'
& $rclone size $dest
