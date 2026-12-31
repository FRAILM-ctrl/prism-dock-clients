param(
  [Parameter(Mandatory=$true)][string]$Installer,
  [Parameter(Mandatory=$true)][string]$DirectoryPackage,
  [Parameter(Mandatory=$true)][string]$OutputDirectory,
  [string]$Destination = (Join-Path $env:LOCALAPPDATA 'Programs\MyArtHub')
)
$ErrorActionPreference = 'Stop'
$installerResolved = (Resolve-Path -LiteralPath $Installer).Path
$packageResolved = (Resolve-Path -LiteralPath $DirectoryPackage).Path
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
$credential = Join-Path $env:APPDATA 'MyArtHub\account.enc'
$before = if (Test-Path -LiteralPath $credential) { (Get-FileHash -LiteralPath $credential).Hash } else { $null }
if (Get-CimInstance Win32_Process -Filter "Name='MyArtHub.exe'") { throw 'Exit MyArtHub through its tray before installation' }
$started = [DateTime]::UtcNow
$process = Start-Process -FilePath $installerResolved -ArgumentList @('/S', ('/D=' + $Destination)) -WindowStyle Hidden -PassThru -Wait
$elapsed = ([DateTime]::UtcNow - $started).TotalSeconds
if ($process.ExitCode -ne 0) { throw ('Installer failed: ' + $process.ExitCode) }
$after = if (Test-Path -LiteralPath $credential) { (Get-FileHash -LiteralPath $credential).Hash } else { $null }
if ($before -ne $after) { throw 'Installer changed the protected login record' }
$result = @{ installer = $installerResolved; sha256 = (Get-FileHash -LiteralPath $installerResolved).Hash; installedAt = $Destination; exitCode = $process.ExitCode; installationSeconds = $elapsed; protectedLoginPreserved = $true }
$result | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $OutputDirectory 'installation.json') -Encoding utf8
$result | ConvertTo-Json
node (Join-Path $PSScriptRoot 'verify-installed-tree.mjs') $packageResolved $Destination (Join-Path $OutputDirectory 'all-files.json')
if ($LASTEXITCODE) { throw 'Installed file comparison failed' }
