<#
.SYNOPSIS
  EmulatorStream.js: build data/compression/extract7z.js on the remote build host and install it, in one command.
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
$repo = (Resolve-Path (Join-Path $here "..\..\..")).Path
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("es-comp-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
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
rm -rf "`$W/es-compression" && mkdir -p "`$W/es-compression" && tar -xf /tmp/es-comp-tools.tar -C "`$W/es-compression" && rm -f /tmp/es-comp-tools.tar
WORK="`$W" bash "`$W/es-compression/build-extract7z.sh" "`$W/es-compression/out"
tar -cf /tmp/es-comp-out.tar -C "`$W/es-compression/out" extract7z.js extract7z.js.sha256
"@
    $sh = Join-Path $tmp "es-comp-run.sh"
    [IO.File]::WriteAllText($sh, $script.Replace("`r`n", "`n"))
    $toolsTar = Join-Path $tmp "es-comp-tools.tar"
    Invoke-Native tar @("-cf", $toolsTar, "-C", $here, "build-extract7z.sh", "extract7z.c", "extract7z-pre.js")
    Push-File $toolsTar "/tmp/es-comp-tools.tar"
    Push-File $sh "/tmp/es-comp-run.sh"
    Invoke-Remote "bash /tmp/es-comp-run.sh"
    $outTar = Join-Path $tmp "out.tar"
    Pull-File "/tmp/es-comp-out.tar" $outTar
    Invoke-Native tar @("-xf", $outTar, "-C", $tmp)
    $want = ((Get-Content (Join-Path $tmp "extract7z.js.sha256")) -split '\s+')[0]
    $got = (Get-FileHash (Join-Path $tmp "extract7z.js") -Algorithm SHA256).Hash.ToLower()
    if ($want -ne $got) { throw "sha256 mismatch: $got (want $want)" }
    Copy-Item (Join-Path $tmp "extract7z.js") (Join-Path $repo "data\compression\extract7z.js") -Force
    Write-Host "== installed data\compression\extract7z.js (sha256 $got)"
}
finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
