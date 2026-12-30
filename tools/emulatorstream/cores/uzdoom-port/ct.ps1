param([Parameter(Mandatory)][string]$Script, [string]$Out, [int]$Ct = 128)
# Run a bash script inside CT $Ct (via pve), optionally save output to a local UTF-8 file.
$ErrorActionPreference = 'Stop'
$name = [IO.Path]::GetFileName($Script)
$tmp = [IO.Path]::GetTempFileName()
[IO.File]::WriteAllText($tmp, ((Get-Content -Raw $Script) -replace "`r", ""))
scp -q $tmp "pve:/tmp/$name"
Remove-Item $tmp
$cmd = "pct push $Ct /tmp/$name /tmp/$name && pct exec $Ct -- bash /tmp/$name 2>&1"
if ($Out) {
  $res = ssh pve $cmd
  $Out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out)
  [IO.File]::WriteAllLines($Out, [string[]]$res)
  "lines: $($res.Count) -> $Out"
} else {
  ssh pve $cmd
}
