<#
  A click on one of the e2e app's windows the way Windows delivers one - as
  window messages - without moving the pointer.

  CDP's Input.dispatchMouseEvent goes straight into the page, after the point
  where Windows decides what a click does; 0.25.1's corner box answered that
  decision with "eat it" and every real click on it was thrown away, while the
  e2e clicks all landed. This replays the OS's part: WM_NCHITTEST, then
  WM_MOUSEACTIVATE, and only if that does not answer MA_NOACTIVATEANDEAT, the
  button messages. The pointer is never moved, per CLAUDE.md.

  What it cannot replay is the activation Windows itself performs after
  MA_ACTIVATE, which carries the right to take the foreground. So a window that
  comes forward under this click comes forward without that right - the harder
  case.

  Only windows of electron.exe are touched - the e2e app, never the installed
  Nib.exe.

  Usage:
    win-click.ps1 click <which> <x> <y>   which = corner | main; x, y in CSS px
    win-click.ps1 front                   is the main window in front?
    win-click.ps1 protection              what Windows does with the box in a screen capture:
                                          0 = it is in the picture, 17 = left out
#>
param([string]$Action, [string]$Which = 'corner', [double]$X = 0, [double]$Y = 0)

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public static class WinClick {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  public static List<IntPtr> Windows() { var list = new List<IntPtr>(); EnumWindows((h, l) => { list.Add(h); return true; }, IntPtr.Zero); return list; }
}
"@

$pids = @((Get-Process -Name electron -ErrorAction SilentlyContinue).Id)
function Get-AppWindows {
  foreach ($h in [WinClick]::Windows()) {
    $p = 0; [void][WinClick]::GetWindowThreadProcessId($h, [ref]$p)
    if ($pids -notcontains $p) { continue }
    $r = New-Object WinClick+RECT; [void][WinClick]::GetWindowRect($h, [ref]$r)
    [pscustomobject]@{ Handle = $h; Pid = $p; Width = $r.R - $r.L; Height = $r.B - $r.T; Rect = $r; Visible = [WinClick]::IsWindowVisible($h); Iconic = [WinClick]::IsIconic($h) }
  }
}
function Find-Window([string]$name) {
  $all = @(Get-AppWindows)
  if ($name -eq 'corner') {
    # 280x92 at any scale, and on screen.
    return $all | Where-Object { $_.Visible -and $_.Height -gt 0 -and [math]::Abs($_.Width / $_.Height - 280 / 92) -lt 0.1 } | Select-Object -First 1
  }
  # The main window: on screen and big, or minimised (whose rect is a 160x28 stub at -32000).
  return $all | Where-Object { $_.Visible -and ($_.Iconic -or $_.Width -ge 800) } | Select-Object -First 1
}
function Lparam([int]$a, [int]$b) { [IntPtr](([int]($b -band 0xffff) -shl 16) -bor ($a -band 0xffff)) }

switch ($Action) {
  'click' {
    $w = Find-Window $Which
    if ($null -eq $w) { '{"ok":false,"why":"no such window on screen"}'; exit }
    $client = New-Object WinClick+RECT; [void][WinClick]::GetClientRect($w.Handle, [ref]$client)
    $css = if ($Which -eq 'corner') { 280 } else { 1240 }
    $scale = $client.R / $css
    $cx = [int][math]::Round($X * $scale); $cy = [int][math]::Round($Y * $scale)
    $pt = New-Object WinClick+POINT; $pt.X = $cx; $pt.Y = $cy
    [void][WinClick]::ClientToScreen($w.Handle, [ref]$pt)
    $hit = [int][WinClick]::SendMessage($w.Handle, 0x84, [IntPtr]::Zero, (Lparam $pt.X $pt.Y))
    $activate = [int][WinClick]::SendMessage($w.Handle, 0x21, $w.Handle, (Lparam $hit 0x201))
    $delivered = $false
    if ($hit -eq 1 -and $activate -ne 4 -and $activate -ne 2) {
      $at = Lparam $cx $cy
      [void][WinClick]::PostMessage($w.Handle, 0x200, [IntPtr]::Zero, $at)
      Start-Sleep -Milliseconds 30
      [void][WinClick]::PostMessage($w.Handle, 0x201, [IntPtr]1, $at)
      Start-Sleep -Milliseconds 60
      [void][WinClick]::PostMessage($w.Handle, 0x202, [IntPtr]::Zero, $at)
      $delivered = $true
    }
    '{{"ok":true,"hit":{0},"mouseActivate":{1},"delivered":{2},"scale":{3}}}' -f $hit, $activate, $delivered.ToString().ToLower(), $scale
  }
  'front' {
    $w = Find-Window 'main'
    if ($null -eq $w) { '{"ok":false,"why":"no main window"}'; exit }
    $pt = New-Object WinClick+POINT
    $pt.X = [int](($w.Rect.L + $w.Rect.R) / 2); $pt.Y = [int](($w.Rect.T + $w.Rect.B) / 2)
    $top = [WinClick]::GetAncestor([WinClick]::WindowFromPoint($pt), 2)
    $fg = [WinClick]::GetForegroundWindow(); $fgPid = 0; [void][WinClick]::GetWindowThreadProcessId($fg, [ref]$fgPid)
    $topPid = 0; [void][WinClick]::GetWindowThreadProcessId($top, [ref]$topPid)
    $over = (Get-Process -Id $topPid -ErrorAction SilentlyContinue).ProcessName
    # Above it only by being always-on-top is not a failure to come forward: no ordinary window can be there.
    $overTopmost = (([WinClick]::GetWindowLong($top, -20) -band 0x8) -ne 0)
    '{{"ok":true,"iconic":{0},"onTop":{1},"foreground":{2},"over":"{3}","overTopmost":{4}}}' -f $w.Iconic.ToString().ToLower(), ($top -eq $w.Handle).ToString().ToLower(), ($fgPid -eq $w.Pid).ToString().ToLower(), $over, $overTopmost.ToString().ToLower()
  }
  'protection' {
    $w = Find-Window 'corner'
    if ($null -eq $w) { '{"ok":false,"why":"no such window on screen"}'; exit }
    $affinity = 0
    $read = [WinClick]::GetWindowDisplayAffinity($w.Handle, [ref]$affinity)
    '{{"ok":{0},"affinity":{1}}}' -f $read.ToString().ToLower(), $affinity
  }
  'list' { Get-AppWindows | ForEach-Object { '{0} {1}x{2} vis={3} iconic={4} at {5},{6}' -f $_.Handle, $_.Width, $_.Height, $_.Visible, $_.Iconic, $_.Rect.L, $_.Rect.T } }
  default { '{"ok":false,"why":"unknown action"}' }
}
