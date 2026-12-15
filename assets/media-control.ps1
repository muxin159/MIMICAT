param([string]$Action = 'toggle', [string]$Source = '', [long]$PositionTicks = 0)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($op, $type) {
  $task = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  $task.Result
}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
try {
  $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  $session = $mgr.GetCurrentSession()
  if (-not $Source -or $Source -like '*MIMICAT*') { Write-Output 'none'; exit 0 }
  if ($session.SourceAppUserModelId -ne $Source) {
    $matching = @($mgr.GetSessions() | Where-Object { $_.SourceAppUserModelId -eq $Source })
    $session = $matching | Where-Object { $_.GetPlaybackInfo().PlaybackStatus -eq 'Playing' } | Select-Object -First 1
    if (-not $session) { $session = $matching | Select-Object -First 1 }
  }
  if (-not $session) { Write-Output 'none'; exit 0 }
  $ok = $false
  switch ($Action) {
    'next' { $ok = Await ($session.TrySkipNextAsync()) ([bool]) }
    'prev' { $ok = Await ($session.TrySkipPreviousAsync()) ([bool]) }
    'seek' {
      $info = $session.GetPlaybackInfo()
      $tl = $session.GetTimelineProperties()
      if ($info.Controls.IsPlaybackPositionEnabled -and $tl.MaxSeekTime -gt $tl.MinSeekTime -and
          $PositionTicks -ge $tl.MinSeekTime.Ticks -and $PositionTicks -le $tl.MaxSeekTime.Ticks) {
        $ok = Await ($session.TryChangePlaybackPositionAsync($PositionTicks)) ([bool])
      }
    }
    'toggle' {
      $info = $session.GetPlaybackInfo()
      if ($info.Controls.IsPlayPauseToggleEnabled) {
        $ok = Await ($session.TryTogglePlayPauseAsync()) ([bool])
      } elseif ($info.PlaybackStatus -eq 'Playing' -and $info.Controls.IsPauseEnabled) {
        $ok = Await ($session.TryPauseAsync()) ([bool])
      } elseif ($info.Controls.IsPlayEnabled) {
        $ok = Await ($session.TryPlayAsync()) ([bool])
      }
    }
  }
  if ($ok) { Write-Output 'ok' } else { Write-Output 'blocked' }
} catch {
  Write-Output 'error'
}
