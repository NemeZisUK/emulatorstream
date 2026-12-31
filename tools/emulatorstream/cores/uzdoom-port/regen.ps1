param([int]$Ct = 128)
# Push this folder, re-apply it on CT $Ct and write patches/uzdoom/0001-libretro-platform-layer.patch from the result.
$ErrorActionPreference = 'Stop'
& "$PSScriptRoot\push.ps1" -Ct $Ct
& "$PSScriptRoot\ct.ps1" -Ct $Ct -Script "$PSScriptRoot\reapply.sh" | Select-Object -Last 3
ssh pve "pct exec $Ct -- bash -c 'cd /work/uzdoom/uzdoom && git diff 5.0.5 es-libretro > /tmp/uz0001.patch' && pct pull $Ct /tmp/uz0001.patch /tmp/uz0001.patch"
scp -q pve:/tmp/uz0001.patch "$PSScriptRoot\..\patches\uzdoom\0001-libretro-platform-layer.patch"
ssh pve "rm -f /tmp/uz0001.patch"
"patch: $((Get-Item "$PSScriptRoot\..\patches\uzdoom\0001-libretro-platform-layer.patch").Length) bytes"
