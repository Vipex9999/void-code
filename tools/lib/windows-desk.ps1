# What a test needs of Windows itself and Node cannot do: windows of a program, its icon in the notification area, the
# native menus Electron opens, the clipboard's files, and every program that starts meanwhile. Called by
# windows-desk.mjs: a command, its arguments as JSON in VOID_DESK, one line of JSON back. ASCII only: Windows PowerShell
# reads a script without a mark in the old code page.
param([Parameter(Mandatory = $true)][string]$Command)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$in = ConvertFrom-Json $(if ($env:VOID_DESK) { $env:VOID_DESK } else { '{}' })

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public class DeskWindow { public long handle; public string kind; public string title; public bool visible; public bool minimized; public int left, top, right, bottom; }
public class DeskProcess { public int pid; public int parent; public string name; public long born; public long gone; }

public static class Desk {
  delegate bool EnumProc(IntPtr hwnd, IntPtr arg);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct NOTIFYICONIDENTIFIER { public uint cbSize; public IntPtr hWnd; public uint uID; public Guid guidItem; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct PROCESSENTRY32 {
    public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID;
    public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
  }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr arg);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
  [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint a, IntPtr b, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int how);
  [DllImport("user32.dll")] static extern bool MoveWindow(IntPtr hwnd, int x, int y, int width, int height, bool draw);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("shell32.dll")] static extern int Shell_NotifyIconGetRect(ref NOTIFYICONIDENTIFIER id, out RECT rect);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Process32FirstW(IntPtr snapshot, ref PROCESSENTRY32 entry);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Process32NextW(IntPtr snapshot, ref PROCESSENTRY32 entry);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

  public static DeskWindow[] Windows(int pid) {
    var list = new List<DeskWindow>();
    EnumWindows((hwnd, arg) => {
      uint owner; GetWindowThreadProcessId(hwnd, out owner);
      if (owner != (uint)pid) return true;
      var kind = new StringBuilder(256); GetClassName(hwnd, kind, 256);
      var title = new StringBuilder(512); GetWindowText(hwnd, title, 512);
      RECT r; GetWindowRect(hwnd, out r);
      list.Add(new DeskWindow { handle = hwnd.ToInt64(), kind = kind.ToString(), title = title.ToString(), visible = IsWindowVisible(hwnd), minimized = IsIconic(hwnd), left = r.left, top = r.top, right = r.right, bottom = r.bottom });
      return true;
    }, IntPtr.Zero);
    return list.ToArray();
  }
  // What a click on the cross sends.
  public static bool Close(long handle) { return PostMessage(new IntPtr(handle), 0x10, IntPtr.Zero, IntPtr.Zero); }

  /** The number of the program's icon behind this window, as Explorer knows it; -1 when Explorer knows none. */
  public static int TrayIcon(long host) {
    for (uint id = 0; id < 200; id++) {
      var wanted = new NOTIFYICONIDENTIFIER { hWnd = new IntPtr(host), uID = id };
      wanted.cbSize = (uint)Marshal.SizeOf(wanted);
      RECT rect;
      if (Shell_NotifyIconGetRect(ref wanted, out rect) == 0) return (int)id;
    }
    return -1;
  }
  /** Where the icon stands on the screen, in the taskbar or in the overflow; null when Explorer shows it nowhere. */
  public static RECT? TrayPlace(long host, int id) {
    var wanted = new NOTIFYICONIDENTIFIER { hWnd = new IntPtr(host), uID = (uint)id };
    wanted.cbSize = (uint)Marshal.SizeOf(wanted);
    RECT rect;
    return id >= 0 && Shell_NotifyIconGetRect(ref wanted, out rect) == 0 ? rect : (RECT?)null;
  }
  public static void Place(long handle, int x, int y, int width, int height) {
    ShowWindow(new IntPtr(handle), 9); MoveWindow(new IntPtr(handle), x, y, width, height, true);
  }
  public static void Hover(int x, int y) { SetCursorPos(x - 2, y); Thread.Sleep(40); SetCursorPos(x, y); }
  /** Tells the program of a click on its icon the way Explorer does (WM_APP + 1 in Electron: the icon, the button). */
  public static void TrayClick(long host, int id, bool left, int pid) {
    LetForeground(pid);
    uint button = left ? 0x201u : 0x204u;
    for (int i = id < 0 ? 0 : id; i <= (id < 0 ? 60 : id); i++) PostMessage(new IntPtr(host), 0x8001, new IntPtr(i), new IntPtr(button));
  }
  /** Windows lets a program come to the front after the user did something for it; Explorer hands that on, so do we. */
  public static void LetForeground(int pid) {
    SystemParametersInfo(0x2001, 0, IntPtr.Zero, 0);
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    AllowSetForegroundWindow(pid);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
  }
  // The Alt pressed for that belongs to the program in front: Void Code opens its own menu on it, which then stands in
  // the way of the next one. A window that is in front already gets none.
  public static void Front(long handle, int pid) {
    if (GetForegroundWindow() == new IntPtr(handle)) return;
    LetForeground(pid); SetForegroundWindow(new IntPtr(handle));
  }
  /** Escape, for a menu nobody clicked: it would stay open and take the next click. */
  public static void Escape() { keybd_event(0x1B, 0, 0, UIntPtr.Zero); keybd_event(0x1B, 0, 2, UIntPtr.Zero); }
  public static void Click(int x, int y, bool right = false) {
    SetCursorPos(x - 2, y); Thread.Sleep(60); SetCursorPos(x, y); Thread.Sleep(120);
    mouse_event(right ? 8u : 2u, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(60); mouse_event(right ? 0x10u : 4u, 0, 0, 0, UIntPtr.Zero);
  }
  /** The right button of the real mouse, at a place in what the window shows. */
  public static void RightClick(long handle, int x, int y) {
    var at = new POINT { x = x, y = y };
    ClientToScreen(new IntPtr(handle), ref at);
    Click(at.x, at.y, true);
  }

  static long Now() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }
  static Dictionary<int, DeskProcess> Running() {
    var all = new Dictionary<int, DeskProcess>();
    IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
    if (snapshot == new IntPtr(-1)) return all;
    try {
      var entry = new PROCESSENTRY32(); entry.dwSize = (uint)Marshal.SizeOf(entry);
      for (bool more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry))
        all[(int)entry.th32ProcessID] = new DeskProcess { pid = (int)entry.th32ProcessID, parent = (int)entry.th32ParentProcessID, name = entry.szExeFile };
    } finally { CloseHandle(snapshot); }
    return all;
  }
  /** Every program that ran while `stop` was missing: those there at the start (born 0) and each one since. */
  public static DeskProcess[] Watch(string ready, string stop, int seconds) {
    var seen = new List<DeskProcess>();
    var now = Running();
    seen.AddRange(now.Values);
    File.WriteAllText(ready, "");
    var clock = Stopwatch.StartNew();
    while (!File.Exists(stop) && clock.Elapsed.TotalSeconds < seconds) {
      Thread.Sleep(15);
      var next = Running();
      if (next.Count == 0) continue;
      long at = Now();
      foreach (var p in now.Values) if (!next.ContainsKey(p.pid) || next[p.pid].parent != p.parent || next[p.pid].name != p.name) p.gone = at;
      foreach (var pid in new List<int>(next.Keys)) {
        DeskProcess before;
        if (now.TryGetValue(pid, out before) && before.gone == 0) next[pid] = before;
        else { next[pid].born = at; seen.Add(next[pid]); }
      }
      now = next;
    }
    return seen.ToArray();
  }
}
'@

# Places are pixels of the screen, however large Windows shows things.
[void][Desk]::SetProcessDPIAware()

function Out-Json($value) { [Console]::Out.WriteLine((ConvertTo-Json -InputObject $value -Compress -Depth 6)) }

# The menu a program opened: a new window of it beside the ones in `known`. Its entries come from Windows' accessibility
# interface, which Chromium fills a moment after somebody asks for the first time.
function Find-Menu([int]$owner, $known, [int]$ms) {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $item = New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::ControlTypeProperty), ([System.Windows.Automation.ControlType]::MenuItem)
  $found = $null
  $until = [DateTime]::UtcNow.AddMilliseconds($ms)
  while ([DateTime]::UtcNow -lt $until) {
    $menu = [Desk]::Windows($owner) | Where-Object { $_.visible -and ($known -notcontains $_.handle) -and ($_.right - $_.left) -gt 20 -and ($_.bottom - $_.top) -gt 20 } | Select-Object -First 1
    if ($menu) {
      $found = @{ window = $menu; items = @() }
      try {
        $element = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$menu.handle)
        $items = @($element.FindAll([System.Windows.Automation.TreeScope]::Subtree, $item))
        if ($items.Count) { $found.items = $items; return $found }
      } catch { }
    }
    Start-Sleep -Milliseconds 200
  }
  return $found
}

switch ($Command) {
  'windows' { Out-Json @([Desk]::Windows($in.pid)) }
  'close' { Out-Json ([Desk]::Close($in.handle)) }
  'front' { [Desk]::Front($in.handle, $in.pid); Out-Json $true }
  'right-click' { [Desk]::RightClick($in.handle, $in.x, $in.y); Out-Json $true }
  'tray' {
    $hidden = [Desk]::Windows($in.pid) | Where-Object { $_.kind -eq 'Electron_NotifyIconHostWindow' } | Select-Object -First 1
    if (-not $hidden) { Out-Json @{ host = $null; id = -1 } } else { Out-Json @{ host = $hidden.handle; id = [Desk]::TrayIcon($hidden.handle) } }
  }
  'tray-place' { $r = [Desk]::TrayPlace($in.host, $in.id); if ($null -eq $r) { Out-Json $null } else { Out-Json @{ left = $r.left; top = $r.top; right = $r.right; bottom = $r.bottom } } }
  'place' { [Desk]::Place($in.handle, $in.x, $in.y, $in.width, $in.height); Out-Json $true }
  'hover' { [Desk]::Hover($in.x, $in.y); Out-Json $true }
  'click' { [Desk]::Click($in.x, $in.y); Out-Json $true }
  'tray-click' { [Desk]::TrayClick($in.host, $in.id, ($in.button -eq 'left'), $in.pid); Out-Json $true }
  'menu' {
    # Reads the open menu and clicks the entry named in `pick`. Where Windows names no entry, `last` clicks the last one.
    $menu = Find-Menu $in.pid @($in.known) 8000
    if (-not $menu) { Out-Json @{ open = $false; items = @(); clicked = $null } }
    else {
      $names = @($menu.items | ForEach-Object { $_.Current.Name })
      $hit = $menu.items | Where-Object { $_.Current.Name -eq $in.pick } | Select-Object -First 1
      $clicked = $null
      if ($hit) {
        $box = $hit.Current.BoundingRectangle
        [Desk]::Click([int]($box.Left + $box.Width / 2), [int]($box.Top + $box.Height / 2)); $clicked = $in.pick
      } elseif (-not $names.Count -and $in.last) {
        [Desk]::Click([int](($menu.window.left + $menu.window.right) / 2), $menu.window.bottom - 26); $clicked = 'the last entry'
      } else { [Desk]::Escape() }
      Out-Json @{ open = $true; items = $names; clicked = $clicked; window = $menu.window }
    }
  }
  'files' {
    # The files on the clipboard, as Explorer would paste them.
    $files = Get-Clipboard -Format FileDropList
    Out-Json @(@($files) | Where-Object { $_ } | ForEach-Object { $_.FullName })
  }
  'set-text' { Set-Clipboard -Value $in.text; Out-Json $true }
  'set-files' { Set-Clipboard -LiteralPath $in.files; Out-Json $true }
  'watch' { Out-Json @([Desk]::Watch($in.ready, $in.stop, $in.seconds)) }
  default { throw "unknown command: $Command" }
}
