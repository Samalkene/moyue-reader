$ErrorActionPreference = 'Stop'

$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$buildDir = Join-Path $root 'build'
$dest = Join-Path $buildDir 'electron'
$zip = Join-Path $buildDir 'electron.zip'

if (Test-Path (Join-Path $dest 'electron.exe')) {
    Write-Host "Electron already present: $dest"
    exit 0
}

New-Item -ItemType Directory -Path $buildDir -Force | Out-Null

$mirrors = @(
    'https://npmmirror.com/mirrors/electron/38.0.0/electron-v38.0.0-win32-x64.zip',
    'https://github.com/electron/electron/releases/download/v38.0.0/electron-v38.0.0-win32-x64.zip'
)

$downloaded = $false
foreach ($url in $mirrors) {
    try {
        Write-Host "Downloading $url"
        Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
        $downloaded = $true
        break
    } catch {
        Write-Host "Mirror failed: $($_.Exception.Message)" -ForegroundColor DarkYellow
    }
}
if (-not $downloaded) {
    throw 'Could not download Electron 38.0.0 for win32-x64.'
}

if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
Expand-Archive -Path $zip -DestinationPath $dest -Force
Remove-Item $zip -Force

if (-not (Test-Path (Join-Path $dest 'electron.exe'))) {
    throw 'Electron extraction failed: electron.exe not found.'
}
Write-Host "Electron ready: $dest"
