# Uploads the staged A2 site (page + every tile release under a2\online\tiles) to a Cloudflare R2
# bucket with rclone. Credentials and the bucket come from an env file (KEY=VALUE lines, # comments),
# loaded into this process only and never printed. Usage: powershell -File upload-a2.ps1 [-EnvFile <path>]
# Release roots staged: tiles\a2 (the release as built) and tiles\a2-lite (the same plus the lighter
# tree and ground layers), each with packs\, releases\, traffic\, join\ and current.json.
param([string]$EnvFile = 'E:\cl_github\cityflows-scratch\tools\rclone\r2.env')
$ErrorActionPreference = 'Stop'
foreach ($line in Get-Content $EnvFile) {
  if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$') { Set-Item "env:$($Matches[1])" $Matches[2] }
}
foreach ($k in 'RCLONE_CONFIG_R2_ACCESS_KEY_ID', 'RCLONE_CONFIG_R2_SECRET_ACCESS_KEY', 'RCLONE_CONFIG_R2_ENDPOINT', 'R2_BUCKET') {
  $v = (Get-Item "env:$k" -ErrorAction SilentlyContinue).Value
  if (-not $v -or $v -match '<') { throw "$k is not set in $EnvFile" }
}
$rclone = 'E:\cl_github\cityflows-scratch\tools\rclone\rclone-v1.76.1-windows-amd64\rclone.exe'
# No config file: the remote "r2" is defined by the RCLONE_CONFIG_R2_* variables alone.
$env:RCLONE_CONFIG = 'E:\cl_github\cityflows-scratch\tools\rclone\empty.conf'
if (-not (Test-Path $env:RCLONE_CONFIG)) { New-Item -ItemType File $env:RCLONE_CONFIG | Out-Null }
$Bucket = $env:R2_BUCKET
$stage = 'E:\cl_github\cityflows-scratch\a2\online'
$common = @('--transfers', '16', '--checkers', '16', '--stats', '30s', '--stats-one-line')
$immutable = 'Cache-Control: public, max-age=31536000, immutable'

# The page (and check.html): cached an hour.
& $rclone copy "$stage\site" "r2:$Bucket" @common --header-upload 'Cache-Control: public, max-age=3600'
$roots = Get-ChildItem "$stage\tiles" -Directory | Where-Object { Test-Path "$($_.FullName)\current.json" }
foreach ($root in $roots) {
  $r = $root.Name
  # Packs, releases, traffic, the join, trains, airport and facts are named by their hash: cached a year, immutable.
  & $rclone copy "$($root.FullName)\packs" "r2:$Bucket/tiles/$r/packs" @common --exclude 'latest.json' --header-upload $immutable
  foreach ($d in 'releases', 'traffic', 'join', 'trains', 'airport', 'facts') {
    if (Test-Path "$($root.FullName)\$d") {
      & $rclone copy "$($root.FullName)\$d" "r2:$Bucket/tiles/$r/$d" @common --header-upload $immutable
    }
  }
  # Last, the pointers: never cached, so a new release shows at once.
  & $rclone copyto "$($root.FullName)\packs\latest.json" "r2:$Bucket/tiles/$r/packs/latest.json" --header-upload 'Cache-Control: no-cache'
  & $rclone copyto "$($root.FullName)\current.json" "r2:$Bucket/tiles/$r/current.json" --header-upload 'Cache-Control: no-cache'
}
& $rclone size "r2:$Bucket"
if ($env:R2_PUBLIC_URL -and $env:R2_PUBLIC_URL -notmatch '<') {
  $u = $env:R2_PUBLIC_URL
  foreach ($root in $roots) {
    "Open ($($root.Name)): $u/index.html?city=a2&tiled&view=3d&tiles=$u/tiles/$($root.Name)/&look=8.457,50.232"
  }
  "Lite ground: add &ground=hybrid (mesh within 1 km) or &ground=raster to the a2-lite link."
  "Host check: $u/check.html"
}
