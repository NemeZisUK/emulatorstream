<#
.SYNOPSIS
  Put EmulatorStream.js into a RomM docker compose install, or take it out again.
.EXAMPLE
  .\tools\emulatorstream\romm\romm-overlay.ps1 install -Ssh docker
  .\tools\emulatorstream\romm\romm-overlay.ps1 sync -Ssh docker
  .\tools\emulatorstream\romm\romm-overlay.ps1 revert -Ssh docker
  .\tools\emulatorstream\romm\romm-overlay.ps1 status -Ssh docker
#>
param(
    [Parameter(Mandatory = $true, Position = 0)][ValidateSet("install", "sync", "revert", "status")][string]$Action,
    [Parameter(Mandatory = $true)][string]$Ssh,
    [string]$RommDir = "/opt/romm",
    [string]$Dest = "/opt/emulatorstream"
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$data = Join-Path $repo "data"
$remoteSh = "/tmp/romm-overlay.sh"
$remoteTgz = "/tmp/emulatorstream-data.tgz"

if ($Action -in "install", "sync") {
    $min = Get-Item (Join-Path $data "emulator.min.js") -ErrorAction SilentlyContinue
    if (-not $min) { throw "data/emulator.min.js missing: run 'npm run minify' first" }
    $newer = Get-ChildItem (Join-Path $data "src") -Recurse -File | Where-Object { $_.LastWriteTime -gt $min.LastWriteTime }
    if ($newer) { throw "data/emulator.min.js is older than data/src ($($newer[0].Name)): run 'npm run minify' first" }
    $tgz = Join-Path $env:TEMP "emulatorstream-data.tgz"
    & tar.exe -czf $tgz -C $data .
    if ($LASTEXITCODE -ne 0) { throw "tar failed" }
    Write-Host ("archive: {0:N1} MB" -f ((Get-Item $tgz).Length / 1MB))
    & scp -q $tgz "${Ssh}:$remoteTgz"
    if ($LASTEXITCODE -ne 0) { throw "scp of the archive failed" }
    Remove-Item $tgz
}
if ($Action -eq "install") {
    & scp -q (Join-Path $PSScriptRoot "romm-cores.json") (Join-Path $PSScriptRoot "romm-cores-merge.py") "${Ssh}:/tmp/"
    if ($LASTEXITCODE -ne 0) { throw "scp of the core table files failed" }
}
& scp -q (Join-Path $PSScriptRoot "romm-overlay.sh") "${Ssh}:$remoteSh"
if ($LASTEXITCODE -ne 0) { throw "scp of romm-overlay.sh failed" }
& ssh $Ssh "sed -i 's/\r$//' $remoteSh && bash $remoteSh $Action $RommDir $Dest $remoteTgz; rc=`$?; rm -f $remoteSh; exit `$rc"
exit $LASTEXITCODE
