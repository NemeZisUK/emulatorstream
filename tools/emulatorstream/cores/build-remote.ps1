<#
.SYNOPSIS
  EmulatorStream.js: build cores on a remote Linux build host and install them into data/cores/, in one command.

.DESCRIPTION
  1. Packs this folder (build scripts + patches) and copies it to the build host (over ssh/scp; with -Pct it
     goes one hop further into a Proxmox container via `pct push`).
  2. Runs build-cores.sh there (one core at a time), then writes SHA256SUMS for the outputs.
  3. Copies the outputs back and runs install-cores.mjs (hash-checked copy into data/cores/).
  The build host must have been set up with ct-setup.sh first.

.EXAMPLE
  .\build-remote.ps1 -Ssh root@buildhost mednafen_psx_hw
.EXAMPLE
  .\build-remote.ps1 -Ssh pve -Pct 128 puae pcsx_rearmed
.EXAMPLE
  .\build-remote.ps1 -Ssh pve -Pct 128 -FetchOnly puae      # no build, just fetch + install existing output
.EXAMPLE
  .\build-remote.ps1 -Ssh pve -Pct 128 -HatariIpf hatari    # private IPF build, never redistribute (docs/ipf.md)
#>
[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Mandatory)] [string] $Ssh,
    [int] $Pct = 0,
    [string] $Work = "/work",
    [switch] $FetchOnly,
    [switch] $HatariIpf,
    [Parameter(Mandatory, Position = 0, ValueFromRemainingArguments)] [string[]] $Cores
)
$ErrorActionPreference = "Stop"
foreach ($c in $Cores) { if ($c -notmatch '^[A-Za-z0-9_]+$') { throw "bad core name: $c" } }
$here = $PSScriptRoot
$repo = (Resolve-Path (Join-Path $here "..\..\..")).Path
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("es-cores-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory $tmp | Out-Null

function Invoke-Native([string] $exe, [string[]] $a) {
    & $exe @a
    if ($LASTEXITCODE -ne 0) { throw "$exe failed (exit $LASTEXITCODE): $($a -join ' ')" }
}
# Run a command on the build host (inside the container when -Pct is set). Only simple, fixed strings go
# through ssh; anything with $ or quotes goes into a script file instead (PowerShell mangles those).
function Invoke-Remote([string] $cmd) {
    if ($Pct) { Invoke-Native ssh @($Ssh, "pct exec $Pct -- $cmd") } else { Invoke-Native ssh @($Ssh, $cmd) }
}
function Push-File([string] $local, [string] $remote) {
    Invoke-Native scp @("-q", $local, "${Ssh}:$remote")
    if ($Pct) { Invoke-Native ssh @($Ssh, "pct push $Pct $remote $remote && rm -f $remote") }
}
function Pull-File([string] $remote, [string] $local) {
    if ($Pct) { Invoke-Native ssh @($Ssh, "pct pull $Pct $remote $remote") }
    Invoke-Native scp @("-q", "${Ssh}:$remote", $local)
    if ($Pct) { Invoke-Native ssh @($Ssh, "rm -f $remote") }
}

try {
    $list = $Cores -join " "
    # <core>-assets.zip is optional (only some cores, e.g. ppsspp, have one); nullglob drops it when absent
    $files = ($Cores | ForEach-Object { "$_-*wasm.data reports/$_.json $_-assets.zi[p]" }) -join " "
    $build = if ($FetchOnly) { "" } else { "bash `"`$W/es-cores/build-cores.sh`" $list || { echo BUILD_FAILED; exit 1; }" }
    $script = @"
#!/bin/bash
set -u
W="$Work"
rm -rf "`$W/es-cores" && mkdir -p "`$W/es-cores" && tar -xf /tmp/es-cores-tools.tar -C "`$W/es-cores" && rm -f /tmp/es-cores-tools.tar
export WORK="`$W"
$(if ($HatariIpf) { "export HATARI_IPF=1" })
$build
cd "`$W/build/output" || exit 1
shopt -s nullglob
sha256sum $files > SHA256SUMS || { echo "missing output files"; exit 1; }
tar -cf /tmp/es-cores-out.tar SHA256SUMS $files
echo REMOTE_DONE
"@
    $sh = Join-Path $tmp "es-cores-run.sh"
    [IO.File]::WriteAllText($sh, $script.Replace("`r`n", "`n"))
    $toolsTar = Join-Path $tmp "es-cores-tools.tar"
    Invoke-Native tar @("-cf", $toolsTar, "-C", $here, "build-cores.sh", "extra-cores.json", "ct-setup.sh", "core-licenses.sh", "patches")

    Push-File $toolsTar "/tmp/es-cores-tools.tar"
    Push-File $sh "/tmp/es-cores-run.sh"
    Write-Host "== $(if ($FetchOnly) { 'fetching from' } else { 'building on' }) $Ssh$(if ($Pct) { " CT $Pct" }): $list"
    Invoke-Remote "bash /tmp/es-cores-run.sh"

    $outTar = Join-Path $tmp "es-cores-out.tar"
    Pull-File "/tmp/es-cores-out.tar" $outTar
    $out = Join-Path $tmp "out"
    New-Item -ItemType Directory $out | Out-Null
    Invoke-Native tar @("-xf", $outTar, "-C", $out)
    Write-Host "== installing into $repo\data\cores"
    Invoke-Native node (@((Join-Path $here "install-cores.mjs"), "--from", $out) + $Cores)
}
finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
