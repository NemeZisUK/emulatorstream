<#
.SYNOPSIS
  Seek index server (esindex container) for a RomM install, so big zipped DOS games get seek indexes.
  Also serves DOS launch hints from DEST/hints (docs/dos-launch.md).
  The reverse proxy part (routes + login check) is done by hand, see docs/romm.md.
.EXAMPLE
  .\tools\emulatorstream\romm\romm-esindex.ps1 install -Ssh docker -Library /mnt/retrobat/roms -Network home-site_default
  .\tools\emulatorstream\romm\romm-esindex.ps1 prebuild -Ssh docker -Folder dos
  .\tools\emulatorstream\romm\romm-esindex.ps1 hints -Ssh docker -HintsDir ..\hints
  .\tools\emulatorstream\romm\romm-esindex.ps1 status -Ssh docker
  .\tools\emulatorstream\romm\romm-esindex.ps1 revert -Ssh docker
#>
param(
    [Parameter(Mandatory = $true, Position = 0)][ValidateSet("install", "revert", "status", "prebuild", "hints")][string]$Action,
    [Parameter(Mandatory = $true)][string]$Ssh,
    [string]$Dest = "/opt/emulatorstream",
    [string]$Library = "/mnt/retrobat/roms",
    [string]$Network = "home-site_default",
    [string]$Folder = "",
    [string]$HintsDir = ""
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$remoteSh = "/tmp/romm-esindex.sh"
$remoteTgz = "/tmp/esindex-app.tgz"
$arg5 = ""

if ($Action -eq "install") {
    $stage = Join-Path $env:TEMP ("esindex-app-" + [guid]::NewGuid().ToString("n"))
    New-Item -ItemType Directory -Path (Join-Path $stage "tools\emulatorstream"), (Join-Path $stage "data\src") | Out-Null
    # Everything index-server.mjs imports (zip, 7z and RAR5 indexes)
    foreach ($f in "index-server.mjs", "indexer.mjs", "seekindex.mjs", "seekindex7z.mjs", "seekindexrar.mjs", "volumes.mjs", "manifest.mjs", "ismain.mjs") {
        Copy-Item (Join-Path $repo "tools\emulatorstream\$f") (Join-Path $stage "tools\emulatorstream")
    }
    foreach ($f in "discswap.js", "doslaunch.js", "inflate.js", "archive7z.js", "lzma.js", "bcj.js", "lzmastream.js", "seekindex2.js", "archiverar.js", "rar5stream.js") {
        Copy-Item (Join-Path $repo "data\src\$f") (Join-Path $stage "data\src")
    }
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
if ($Action -eq "hints") {
    if (-not $HintsDir -or -not (Test-Path -PathType Container $HintsDir)) { throw "-HintsDir must be a local folder (library paths inside, e.g. roms\dos\Game.zip.json)" }
    $bad = @()
    foreach ($f in Get-ChildItem -Recurse -File -Filter *.zip.json $HintsDir) {
        $out = & node -e "const fs=require('fs');try{JSON.parse(fs.readFileSync(process.argv[1],'utf8').replace(/^﻿/,''))}catch(e){console.log(e.message);process.exit(1)}" $f.FullName
        if ($LASTEXITCODE -ne 0) { $bad += "$($f.Name): $out" }
    }
    if ($bad.Count) { throw ("not JSON:`n" + ($bad -join "`n")) }
    $tgz = Join-Path $env:TEMP "esindex-hints.tgz"
    & tar.exe -czf $tgz -C (Resolve-Path $HintsDir).Path .
    if ($LASTEXITCODE -ne 0) { throw "tar failed" }
    & scp -q $tgz "${Ssh}:$remoteTgz"
    if ($LASTEXITCODE -ne 0) { throw "scp of the hints failed" }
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
