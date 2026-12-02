# FORK: copies settings from the installed OpenCode into the fork's own folder (%APPDATA%\opencode-fork).
# The installed OpenCode is only read. Existing files in the fork's folder are kept unless -Force is given.
#
#   .\import-settings.ps1              config (opencode.json, skills, ...) and the desktop app's own settings
#   .\import-settings.ps1 -WithData    also sessions, projects and provider logins (a copy of the database)
#   .\import-settings.ps1 -Stop        end the fork and its background service first, if they are running
param(
  [switch]$WithData,
  [switch]$Force,
  [switch]$Stop
)

$ErrorActionPreference = "Stop"
$root = Join-Path $env:APPDATA "opencode-fork"
$installed = @{
  config  = Join-Path $env:USERPROFILE ".config\opencode"
  data    = Join-Path $env:USERPROFILE ".local\share\opencode"
  desktop = Join-Path $env:APPDATA "ai.opencode.desktop"
}
$fork = @{
  config  = Join-Path $root "config\opencode"
  data    = Join-Path $root "data\opencode"
  desktop = Join-Path $root "desktop"
}

# The fork's background service keeps running after its window closes, and holds the database open.
# The app's main process does not name its profile on its command line, so it is found by its name.
$running = Get-CimInstance Win32_Process | Where-Object {
  $_.ProcessId -ne $PID -and ($_.Name -eq "OpenCode Dev.exe" -or ($_.CommandLine -and $_.CommandLine.Contains($root) -and $_.Name -ne "powershell.exe"))
}
if ($running -and -not $Stop) { throw "The fork or its background service is running. Run this again with -Stop to end them first." }
$running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
if ($running) { Start-Sleep -Seconds 2 }

function Copy-Kept($source, $target) {
  if (-not (Test-Path $source)) { return }
  # An existing folder is filled in, not skipped: the fork creates some of them empty on its first start.
  if ((Test-Path $source -PathType Container) -and (Test-Path $target -PathType Container)) {
    Get-ChildItem $source -Force | ForEach-Object { Copy-Kept $_.FullName (Join-Path $target $_.Name) }
    return
  }
  if ((Test-Path $target) -and -not $Force) { Write-Host "kept     $target"; return }
  New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
  Copy-Item $source $target -Recurse -Force
  Write-Host "copied   $target"
}

function Copy-Database($source, $target) {
  if (-not (Test-Path $source)) { return }
  if (Test-Path $target) {
    if (-not $Force) { Write-Host "kept     $target"; return }
    Remove-Item $target, "$target-shm", "$target-wal" -ErrorAction SilentlyContinue
  }
  New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
  bun (Join-Path $PSScriptRoot "copy-database.ts") $source $target
  if ($LASTEXITCODE -ne 0) { throw "Could not copy $source" }
  Write-Host "copied   $target"
}

# The service files hold the installed service's port and password; the fork keeps its own.
Get-ChildItem $installed.config -Force | Where-Object { $_.Name -notlike "service*.json" } | ForEach-Object {
  Copy-Kept $_.FullName (Join-Path $fork.config $_.Name)
}
Copy-Kept (Join-Path $installed.desktop "opencode.settings") (Join-Path $fork.desktop "opencode.settings")

if ($WithData) {
  # The fork's CLI is built for the `local` channel, which names its database opencode-local.db.
  Copy-Database (Join-Path $installed.data "opencode.db") (Join-Path $fork.data "opencode-local.db")
  # Open tabs, used projects and appearance. Copied only with the sessions its tabs point at.
  Copy-Database (Join-Path $installed.desktop "drafts.sqlite") (Join-Path $fork.desktop "drafts.sqlite")
}
