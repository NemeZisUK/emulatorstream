param([int]$Ct = 128)
# Pack this folder and put it in CT $Ct as /tmp/uzport.tgz (reapply.sh unpacks it).
$ErrorActionPreference = 'Stop'
$tgz = Join-Path $env:TEMP 'uzport.tgz'
tar -czf $tgz -C $PSScriptRoot --exclude=push.ps1 .
scp -q $tgz pve:/tmp/uzport.tgz
ssh pve "pct push $Ct /tmp/uzport.tgz /tmp/uzport.tgz"
Remove-Item $tgz
"pushed"
