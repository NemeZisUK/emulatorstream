<#
.SYNOPSIS
  EmulatorStream.js: build data/compression/extract7z.js + extractlibarchive.js on the remote build host and
  install them, in one command.
.EXAMPLE
  .\build-remote.ps1 -Ssh pve -Pct 128
  .\build-remote.ps1 -Ssh pve -Pct 128 -Workers extractlibarchive
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Ssh,
    [int] $Pct = 0,
    [string] $Work = "/work",
    [ValidateSet("extract7z", "extractlibarchive")] [string[]] $Workers = @("extract7z", "extractlibarchive")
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
for w in $($Workers -join ' '); do WORK="`$W" bash "`$W/es-compression/build-`$w.sh" "`$W/es-compression/out"; done
tar -cf /tmp/es-comp-out.tar -C "`$W/es-compression/out" $(($Workers | ForEach-Object { "$_.js $_.js.sha256" }) -join ' ')
"@
    $sh = Join-Path $tmp "es-comp-run.sh"
    [IO.File]::WriteAllText($sh, $script.Replace("`r`n", "`n"))
    $toolsTar = Join-Path $tmp "es-comp-tools.tar"
    $files = $Workers | ForEach-Object { "build-$_.sh", "$_.c", "$_-pre.js" }
    Invoke-Native tar (@("-cf", $toolsTar, "-C", $here) + $files)
    Push-File $toolsTar "/tmp/es-comp-tools.tar"
    Push-File $sh "/tmp/es-comp-run.sh"
    Invoke-Remote "bash /tmp/es-comp-run.sh"
    $outTar = Join-Path $tmp "out.tar"
    Pull-File "/tmp/es-comp-out.tar" $outTar
    Invoke-Native tar @("-xf", $outTar, "-C", $tmp)
    foreach ($w in $Workers) {
        $want = ((Get-Content (Join-Path $tmp "$w.js.sha256")) -split '\s+')[0]
        $got = (Get-FileHash (Join-Path $tmp "$w.js") -Algorithm SHA256).Hash.ToLower()
        if ($want -ne $got) { throw "$w sha256 mismatch: $got (want $want)" }
        Copy-Item (Join-Path $tmp "$w.js") (Join-Path $repo "data\compression\$w.js") -Force
        Write-Host "== installed data\compression\$w.js (sha256 $got)"
    }
}
finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
