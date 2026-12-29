<#
.SYNOPSIS
  Put this checkout's data/ into a RomM docker compose install over ssh, or take it out again.
  Runs integrations/romm/install.sh on the docker host (see integrations/romm/README.md).
.EXAMPLE
  .\tools\emulatorstream\romm\romm-overlay.ps1 install -Ssh docker
  .\tools\emulatorstream\romm\romm-overlay.ps1 sync -Ssh docker
  .\tools\emulatorstream\romm\romm-overlay.ps1 rollback -Ssh docker
  .\tools\emulatorstream\romm\romm-overlay.ps1 revert -Ssh docker
  .\tools\emulatorstream\romm\romm-overlay.ps1 status -Ssh docker
#>
param(
    [Parameter(Mandatory = $true, Position = 0)][ValidateSet("install", "sync", "rollback", "revert", "status")][string]$Action,
    [Parameter(Mandatory = $true)][string]$Ssh,
    [string]$RommDir = "/opt/romm",
    [string]$Dest = "/opt/emulatorstream"
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$data = Join-Path $repo "data"
$tmp = "/tmp/emulatorstream-overlay"
$opts = "--romm-dir '$RommDir' --dest '$Dest'"

& ssh $Ssh "rm -rf $tmp && mkdir -p $tmp"
if ($LASTEXITCODE -ne 0) { throw "ssh to $Ssh failed" }
$files = @((Join-Path $repo "integrations\romm\install.sh"))
if ($Action -in "install", "sync") {
    $min = Get-Item (Join-Path $data "emulator.min.js") -ErrorAction SilentlyContinue
    if (-not $min) { throw "data/emulator.min.js missing: run 'npm run minify' first" }
    $newer = Get-ChildItem (Join-Path $data "src") -Recurse -File | Where-Object { $_.LastWriteTime -gt $min.LastWriteTime }
    if ($newer) { throw "data/emulator.min.js is older than data/src ($($newer[0].Name)): run 'npm run minify' first" }
    $tgz = Join-Path $env:TEMP "emulatorstream-data.tgz"
    & tar.exe -czf $tgz -C $data .
    if ($LASTEXITCODE -ne 0) { throw "tar failed" }
    Write-Host ("archive: {0:N1} MB" -f ((Get-Item $tgz).Length / 1MB))
    $files += $tgz, (Join-Path $PSScriptRoot "romm-cores.json"), (Join-Path $PSScriptRoot "romm-cores-merge.py")
    $opts += " --archive $tmp/emulatorstream-data.tgz --cores $tmp/romm-cores.json --merge $tmp/romm-cores-merge.py"
}
& scp -q @files "${Ssh}:$tmp/"
if ($LASTEXITCODE -ne 0) { throw "scp failed" }
if ($tgz) { Remove-Item $tgz }
$verb = if ($Action -in "install", "sync") { "update" } else { $Action }
& ssh $Ssh "sed -i 's/\r$//' $tmp/install.sh && bash $tmp/install.sh $verb $opts; rc=`$?; rm -rf $tmp; exit `$rc"
exit $LASTEXITCODE
