param([switch]$Probe, [switch]$ReleaseOnly, [int]$X, [int]$Y)

$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies 'Accessibility' -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class DesktopInput {
  public static volatile bool InputClosed;
  public static volatile bool TrackFiles;
  public static void StartInput() {
    var reader = new Thread(() => {
      string command;
      while ((command = Console.ReadLine()) != null) TrackFiles = command == "track-files";
      InputClosed = true;
    });
    reader.IsBackground = true;
    reader.Start();
  }
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] public static extern uint GetDoubleClickTime();
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  public static void UsePhysicalCoordinates() {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {}
  }
  [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr h, StringBuilder text, int limit);
  [DllImport("oleacc.dll")] private static extern int AccessibleObjectFromPoint(Point p,
    [MarshalAs(UnmanagedType.Interface)] out Accessibility.IAccessible accessible,
    [MarshalAs(UnmanagedType.Struct)] out object child);
  public static IntPtr Root(Point p) { return GetAncestor(WindowFromPoint(p), 2); }
  public static bool IsDesktop(Point p) {
    var name = new StringBuilder(256);
    GetClassName(Root(p), name, name.Capacity);
    return name.ToString() == "Progman" || name.ToString() == "WorkerW";
  }
  public static bool IsEmptyDesktopList(Point p) {
    if (!IsDesktop(p)) return false;
    try {
      Accessibility.IAccessible accessible;
      object child;
      if (AccessibleObjectFromPoint(p, out accessible, out child) != 0 || accessible == null ||
          !(child is int) || (int)child != 0) return false;
      try {
        return Convert.ToInt32(accessible.get_accRole(0)) == 0x21;
      } finally { Marshal.ReleaseComObject(accessible); }
    } catch { return false; }
  }
}
'@
[DesktopInput]::UsePhysicalCoordinates()

if ($Probe) {
  $p = New-Object DesktopInput+Point
  $p.X = $X
  $p.Y = $Y
  if ([DesktopInput]::IsDesktop($p)) { 'desktop' } else { [DesktopInput]::Root($p).ToInt64() }
  exit
}

$clock = [Diagnostics.Stopwatch]::StartNew()
$doubleClick = [DesktopInput]::GetDoubleClickTime()
$toleranceX = [Math]::Max(2, [DesktopInput]::GetSystemMetrics(36))
$toleranceY = [Math]::Max(2, [DesktopInput]::GetSystemMetrics(37))
$previous = $null
$press = $null
$wasDown = $false
$lastFileHit = -1000
[Console]::WriteLine('desktop-ready')
[DesktopInput]::StartInput()
while ($true) {
  if ([DesktopInput]::InputClosed) { break }
  $down = [DesktopInput]::GetAsyncKeyState(1) -lt 0
  if ($down -and [DesktopInput]::TrackFiles -and ($clock.ElapsedMilliseconds - $lastFileHit -ge 20)) {
    $lastFileHit = $clock.ElapsedMilliseconds
    $cursor = New-Object DesktopInput+Point
    [void][DesktopInput]::GetCursorPos([ref]$cursor)
    $hit = if ([DesktopInput]::IsDesktop($cursor)) { 'desktop' } else { [DesktopInput]::Root($cursor).ToInt64() }
    [Console]::WriteLine("file-hit $hit")
  }
  if ($down -ne $wasDown) {
    $point = New-Object DesktopInput+Point
    [void][DesktopInput]::GetCursorPos([ref]$point)
    $now = $clock.ElapsedMilliseconds
    if ($down) {
      $press = @{ x=$point.X; y=$point.Y; at=$now; blank=(-not $ReleaseOnly -and [DesktopInput]::IsEmptyDesktopList($point)) }
    } else {
      if ([DesktopInput]::TrackFiles -or $now - $lastFileHit -lt 100) {
        $hit = if ([DesktopInput]::IsDesktop($point)) { 'desktop' } else { [DesktopInput]::Root($point).ToInt64() }
        [Console]::WriteLine("file-up $($point.X) $($point.Y) $hit")
      }
      [Console]::WriteLine('left-up')
      if ($press -and $press.blank -and $now-$press.at -le $doubleClick -and [DesktopInput]::IsDesktop($point) -and
      [Math]::Abs($point.X-$press.x) -le $toleranceX -and [Math]::Abs($point.Y-$press.y) -le $toleranceY) {
        if ($previous -and $press.at-$previous.at -le $doubleClick -and
          [Math]::Abs($press.x-$previous.x) -le $toleranceX -and [Math]::Abs($press.y-$previous.y) -le $toleranceY) {
          [Console]::WriteLine('desktop-double-click')
          $previous = $null
        } else {
          $previous = $press
        }
      } else {
        $previous = $null
      }
    }
    $wasDown = $down
  }
  Start-Sleep -Milliseconds 6
}
