# FORK: builds the desktop app with the fork's own CLI into dist\desktop\app, without the updater feed.
#   .\script\fork\build.ps1              the unpacked app
#   .\script\fork\build.ps1 -Installer   also dist\desktop\opencode-desktop-win-x64.exe
param([switch]$Installer)

$ErrorActionPreference = "Stop"
$repo = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$app = Join-Path $repo "dist\desktop\app"

$running = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($app) }
if ($running) { throw "The fork is running from $app. Quit it first." }

function Invoke-Step($directory, $command) {
  Push-Location (Join-Path $repo $directory)
  try {
    cmd /c $command
    if ($LASTEXITCODE -ne 0) { throw "$command failed in $directory" }
  } finally {
    Pop-Location
  }
}

# The `local` channel gives the CLI its own service registration, port and database, apart from an installed OpenCode.
$env:OPENCODE_CHANNEL = "local"
$env:OPENCODE_TARGET = "windows-x64-baseline"
Invoke-Step "packages\cli" "bun run script/build.ts --skip-install"

$env:OPENCODE_CHANNEL = "dev"
Remove-Item env:OPENCODE_TARGET
Invoke-Step "packages\desktop" "bun run build"
Invoke-Step "packages\desktop" "bun run pack"

# Without its feed the updater is off, so an official build never replaces this one.
Remove-Item (Join-Path $app "resources\app-update.yml") -ErrorAction SilentlyContinue
if ($Installer) {
  # Packaging the installer clears dist\desktop, so the app waits outside it.
  $staged = Join-Path ([IO.Path]::GetTempPath()) "opencode-fork-app"
  Remove-Item $staged -Recurse -Force -ErrorAction SilentlyContinue
  Move-Item $app $staged
  $env:OPENCODE_DESKTOP_APP = $staged
  try { Invoke-Step "packages\desktop" "bun run pack" } finally { Remove-Item env:OPENCODE_DESKTOP_APP }
  Move-Item $staged $app
}

Write-Host "Built $(Join-Path $app 'OpenCode Dev.exe') with CLI $(Get-Content (Join-Path $app 'resources\opencode-cli.version'))"
