<#
.SYNOPSIS
  Seek index server (esindex container) for a RomM install, so big zipped DOS games get seek indexes.
  The reverse proxy part (route + login check) is done by hand, see docs/romm.md.
.EXAMPLE
  .\tools\emulatorstream\romm\romm-esindex.ps1 install -Ssh docker -Library /mnt/retrobat/roms -Network home-site_default
  .\tools\emulatorstream\romm\romm-esindex.ps1 prebuild -Ssh docker -Folder dos
  .\tools\emulatorstream\romm\romm-esindex.ps1 status -Ssh docker
  .\tools\emulatorstream\romm\romm-esindex.ps1 revert -Ssh docker
#>
param(
    [Parameter(Mandatory = $true, Position = 0)][ValidateSet("install", "revert", "status", "prebuild")][string]$Action,
    [Parameter(Mandatory = $true)][string]$Ssh,
    [string]$Dest = "/opt/emulatorstream",
    [string]$Library = "/mnt/retrobat/roms",
    [string]$Network = "home-site_default",
    [string]$Folder = ""
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$remoteSh = "/tmp/romm-esindex.sh"
$remoteTgz = "/tmp/esindex-app.tgz"
$arg5 = ""

if ($Action -eq "install") {
    $stage = Join-Path $env:TEMP ("esindex-app-" + [guid]::NewGuid().ToString("n"))
    New-Item -ItemType Directory -Path (Join-Path $stage "tools\emulatorstream"), (Join-Path $stage "data\src") | Out-Null
    foreach ($f in "index-server.mjs", "indexer.mjs", "seekindex.mjs", "manifest.mjs") {
        Copy-Item (Join-Path $repo "tools\emulatorstream\$f") (Join-Path $stage "tools\emulatorstream")
    }
    Copy-Item (Join-Path $repo "data\src\discswap.js") (Join-Path $stage "data\src")
    [IO.File]::WriteAllText((Join-Path $stage "package.json"), "{ `"type`": `"module`" }`n")
    $tgz = Join-Path $env:TEMP "esindex-app.tgz"
    & tar.exe -czf $tgz -C $stage .
    if ($LASTEXITCODE -ne 0) { throw "tar failed" }
    Remove-Item -Recurse -Force $stage
    & scp -q $tgz "${Ssh}:$remoteTgz"
    if ($LASTEXITCODE -ne 0) { throw "scp of the app failed" }
    Remove-Item $tgz
    $arg5 = $remoteTgz
}
if ($Action -eq "prebuild") {
    if ($Folder -notmatch '^[A-Za-z0-9._-]+$') { throw "-Folder must be one library folder name, e.g. dos" }
    $arg5 = $Folder
}
& scp -q (Join-Path $PSScriptRoot "romm-esindex.sh") "${Ssh}:$remoteSh"
if ($LASTEXITCODE -ne 0) { throw "scp of romm-esindex.sh failed" }
& ssh $Ssh "sed -i 's/\r$//' $remoteSh && bash $remoteSh $Action '$Dest' '$Library' '$Network' '$arg5'; rc=`$?; rm -f $remoteSh; exit `$rc"
exit $LASTEXITCODE
