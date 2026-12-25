<#
.SYNOPSIS
  EmulatorStream.js: build tools/emulatorstream/rahash/rahash.cjs on the remote build host and install it, in one command.
  The host needs a core built first (rcheevos is taken from its RetroArch tree).
.EXAMPLE
  .\build-remote.ps1 -Ssh pve -Pct 128
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Ssh,
    [int] $Pct = 0,
    [string] $Work = "/work"
)
$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("es-rahash-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory $tmp | Out-Null

function Invoke-Native([string] $exe, [string[]] $a) {
    & $exe @a
    if ($LASTEXITCODE -ne 0) { throw "$exe failed (exit $LASTEXITCODE): $($a -join ' ')" }
}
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
    $script = @"
#!/bin/bash
set -eu
W="$Work"
rm -rf "`$W/es-rahash/src" && mkdir -p "`$W/es-rahash/src" && tar -xf /tmp/es-rahash-src.tar -C "`$W/es-rahash/src" && rm -f /tmp/es-rahash-src.tar
WORK="`$W" bash "`$W/es-rahash/src/build-rahash.sh" "`$W/es-rahash/out"
tar -cf /tmp/es-rahash-out.tar -C "`$W/es-rahash/out" rahash.js rahash.js.sha256
"@
    $sh = Join-Path $tmp "es-rahash-run.sh"
    [IO.File]::WriteAllText($sh, $script.Replace("`r`n", "`n"))
    foreach ($n in "build-rahash.sh", "rahash.c") {
        [IO.File]::WriteAllText((Join-Path $tmp $n), ([IO.File]::ReadAllText((Join-Path $here $n)) -replace "`r", ""))
    }
    $srcTar = Join-Path $tmp "es-rahash-src.tar"
    Invoke-Native tar @("-cf", $srcTar, "-C", $tmp, "build-rahash.sh", "rahash.c")
    Push-File $srcTar "/tmp/es-rahash-src.tar"
    Push-File $sh "/tmp/es-rahash-run.sh"
    Invoke-Remote "bash /tmp/es-rahash-run.sh"
    $outTar = Join-Path $tmp "out.tar"
    Pull-File "/tmp/es-rahash-out.tar" $outTar
    New-Item -ItemType Directory (Join-Path $tmp "out") | Out-Null
    Invoke-Native tar @("-xf", $outTar, "-C", (Join-Path $tmp "out"))
    $want = ((Get-Content (Join-Path $tmp "out\rahash.js.sha256")) -split '\s+')[0]
    $got = (Get-FileHash (Join-Path $tmp "out\rahash.js") -Algorithm SHA256).Hash.ToLower()
    if ($want -ne $got) { throw "sha256 mismatch: $got (want $want)" }
    Copy-Item (Join-Path $tmp "out\rahash.js") (Join-Path $here "rahash.cjs") -Force
    Write-Host "== installed tools\emulatorstream\rahash\rahash.cjs (sha256 $got)"
}
finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
