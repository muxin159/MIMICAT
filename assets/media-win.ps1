param([switch]$Once)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($op, $type) {
  $task = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $task.Wait(2500)) { throw 'Media session request timed out.' }
  $task.Result
}
$managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$propertiesType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$mgr = $null
do {
  $out = '{}'
  try {
    if (-not $mgr) { $mgr = Await ($managerType::RequestAsync()) $managerType }
    $session = $null
    $info = $null
    $all = @()
    try { $all += $mgr.GetCurrentSession() } catch { Write-Verbose $_ }
    try { $all += @($mgr.GetSessions()) } catch { Write-Verbose $_ }
    foreach ($candidate in $all) {
      if (-not $candidate -or $candidate.SourceAppUserModelId -like '*MIMICAT*') { continue }
      try { $candidateInfo = $candidate.GetPlaybackInfo() } catch { continue }
      if (-not $candidateInfo -or $candidateInfo.PlaybackStatus -eq 'Closed') { continue }
      if (-not $session -or $candidateInfo.PlaybackStatus -eq 'Playing') {
        $session = $candidate
        $info = $candidateInfo
      }
      if ($info.PlaybackStatus -eq 'Playing') { break }
    }
    if ($session) {
      $props = $null
      $tl = $null
      $updatedAt = 0
      $neteaseId = ''
      try {
        $props = Await ($session.TryGetMediaPropertiesAsync()) $propertiesType
        foreach ($genre in $props.Genres) {
          if ([string]$genre -match '^NCM-([1-9][0-9]{0,15})$') {
            $neteaseId = $Matches[1]
            break
          }
        }
      } catch { Write-Verbose $_ }
      try {
        $tl = $session.GetTimelineProperties()
        if ($tl -and $tl.LastUpdatedTime) {
          $updatedAt = [Math]::Max([long]0, $tl.LastUpdatedTime.ToUnixTimeMilliseconds())
        }
      } catch { Write-Verbose $_ }
      $out = [pscustomobject]@{
        app      = [string]$session.SourceAppUserModelId
        title    = [string]$props.Title
        artist   = [string]$props.Artist
        album    = [string]$props.AlbumTitle
        neteaseId = $neteaseId
        status   = [string]$info.PlaybackStatus
        position = [double]$tl.Position.TotalSeconds
        start    = [double]$tl.StartTime.TotalSeconds
        end      = [double]$tl.EndTime.TotalSeconds
        seekMin  = [double]$tl.MinSeekTime.TotalSeconds
        seekMax  = [double]$tl.MaxSeekTime.TotalSeconds
        updatedAt = $updatedAt
        rate     = $(if ($info.PlaybackRate -gt 0) { [double]$info.PlaybackRate } else { 1.0 })
        canSeek  = [bool]($info.Controls.IsPlaybackPositionEnabled -and $tl.MaxSeekTime -gt $tl.MinSeekTime)
        canPrev  = [bool]$info.Controls.IsPreviousEnabled
        canNext  = [bool]$info.Controls.IsNextEnabled
        canToggle = [bool]($info.Controls.IsPlayPauseToggleEnabled -or
          $(if ($info.PlaybackStatus -eq 'Playing') { $info.Controls.IsPauseEnabled } else { $info.Controls.IsPlayEnabled }))
      } | ConvertTo-Json -Compress
    }
  } catch {
    if ($Once) { throw $_.Exception.GetBaseException() }
    $out = '{}'
    $mgr = $null
  }
  Write-Output $out
  if (-not $Once) { Start-Sleep -Milliseconds 600 }
} while (-not $Once)
