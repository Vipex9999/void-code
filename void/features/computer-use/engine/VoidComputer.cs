// Void Code computer use: the native engine (Windows).
//
// One long-running process per Void Code server. It reads one JSON request per line on stdin and writes one
// JSON answer per line on stdout: {"id":1,"cmd":"capture",...} -> {"id":1,"ok":true,...}.
// It only does what it is told: screenshots, real mouse and keyboard input (SendInput), window lists,
// minimising and restoring windows, the clipboard. Every decision (which app may be used, how) is made by
// service.mjs before a request reaches it.
//
// Built on the user's machine with the C# compiler that ships with Windows (.NET Framework 4, C# 5):
//   csc /target:exe /platform:anycpu /optimize+ /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll
//       /r:System.Drawing.dll /r:Microsoft.CSharp.dll /lib:<.NET folder>\WPF /r:UIAutomationClient.dll
//       /r:UIAutomationTypes.dll /r:UIAutomationProvider.dll /r:WindowsBase.dll /out:VoidComputer.exe
//       VoidComputer.cs Settle.cs Pictures.cs Elements.cs UiaElements.cs
// (windows.mjs does it.)
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace VoidCode.ComputerUse
{
    static class Native
    {
        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)]
        public struct WINDOWPLACEMENT
        {
            public int length; public int flags; public int showCmd;
            public POINT ptMinPosition; public POINT ptMaxPosition; public RECT rcNormalPosition;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct MOUSEINPUT { public int dx; public int dy; public int mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)]
        public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
        [StructLayout(LayoutKind.Explicit)]
        public struct InputUnion
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
            [FieldOffset(0)] public HARDWAREINPUT hi;
        }
        [StructLayout(LayoutKind.Sequential)]
        public struct INPUT { public uint type; public InputUnion U; }

        public const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
        public const uint MOUSEEVENTF_MOVE = 0x0001, MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004,
            MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010, MOUSEEVENTF_MIDDLEDOWN = 0x0020,
            MOUSEEVENTF_MIDDLEUP = 0x0040, MOUSEEVENTF_WHEEL = 0x0800, MOUSEEVENTF_HWHEEL = 0x1000,
            MOUSEEVENTF_VIRTUALDESK = 0x4000, MOUSEEVENTF_ABSOLUTE = 0x8000;
        public const uint KEYEVENTF_EXTENDEDKEY = 0x0001, KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;

        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] public static extern short VkKeyScanW(char ch);
        [DllImport("user32.dll")] public static extern uint MapVirtualKeyW(uint code, uint mapType);

        public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumWindowsProc cb, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
        [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hwnd, int index);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder sb, int max);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, StringBuilder sb, int max);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT r);
        [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
        [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT wp);
        [DllImport("user32.dll")] public static extern bool SetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT wp);
        [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int pid);
        [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
        [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
        [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out RECT value, int size);

        [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder sb, ref int size);
        [DllImport("advapi32.dll")] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll")] public static extern bool GetTokenInformation(IntPtr token, int cls, out int info, int len, out int retLen);
        [DllImport("kernel32.dll")] public static extern IntPtr GetCurrentProcess();
        [DllImport("ntdll.dll")] public static extern int NtQueryInformationProcess(IntPtr h, int cls, ref PROCESS_BASIC_INFORMATION info, int len, out int retLen);
        [DllImport("kernel32.dll")] public static extern bool ReadProcessMemory(IntPtr h, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);
        [DllImport("kernel32.dll")] public static extern bool IsWow64Process(IntPtr h, out bool wow64);
        [DllImport("kernel32.dll")] public static extern bool GetProcessTimes(IntPtr h, out long created, out long exited, out long kernel, out long user);

        [StructLayout(LayoutKind.Sequential)]
        public struct PROCESS_BASIC_INFORMATION { public IntPtr ExitStatus; public IntPtr PebBaseAddress; public IntPtr AffinityMask; public IntPtr BasePriority; public IntPtr UniqueProcessId; public IntPtr InheritedFromUniqueProcessId; }

        [StructLayout(LayoutKind.Sequential)]
        public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }
        [DllImport("user32.dll")] public static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
        [DllImport("user32.dll")] public static extern bool PeekMessage(out MSG msg, IntPtr hwnd, uint min, uint max, uint remove);
        [DllImport("user32.dll")] public static extern bool PostThreadMessage(uint thread, uint msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint vk);
        [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr hwnd, int id);
        [StructLayout(LayoutKind.Sequential)] public struct MOUSEHOOK { public POINT pt; public int mouseData; public uint flags; public uint time; public IntPtr dwExtraInfo; }
        public delegate IntPtr HookProc(int code, IntPtr what, IntPtr info);
        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetWindowsHookEx(int kind, HookProc proc, IntPtr module, uint thread);
        [DllImport("user32.dll")] public static extern bool UnhookWindowsHookEx(IntPtr hook);
        [DllImport("user32.dll")] public static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr what, IntPtr info);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr GetModuleHandle(string name);
        public const uint WM_QUIT = 0x12, WM_HOTKEY = 0x312, WM_APP = 0x8000, MOD_NOREPEAT = 0x4000;

        public const int GWL_STYLE = -16, GWL_EXSTYLE = -20;
        public const int WS_EX_TOOLWINDOW = 0x80, WS_EX_NOACTIVATE = 0x08000000, WS_EX_TRANSPARENT = 0x20;
        public const uint GW_OWNER = 4, GA_ROOT = 2, GA_ROOTOWNER = 3;
        public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9, DWMWA_CLOAKED = 14;
        public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        public const int SW_SHOWMINNOACTIVE = 7, SW_RESTORE = 9, SW_SHOWNOACTIVATE = 4, SW_SHOW = 5;

        [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(POINT p, uint flags);
        [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);

        // App icons as the shell draws them (classic programs and Store apps alike).
        [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx; public int cy; }
        [StructLayout(LayoutKind.Sequential)]
        public struct BITMAP { public int bmType, bmWidth, bmHeight, bmWidthBytes; public ushort bmPlanes, bmBitsPixel; public IntPtr bmBits; }
        [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr phbm); }
        [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
        public static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory factory);
        [DllImport("gdi32.dll")] public static extern int GetObject(IntPtr h, int size, out BITMAP bm);
        [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr h);
        public const int SIIGBF_ICONONLY = 0x4;
    }

    class WindowInfo
    {
        public long hwnd; public int pid; public string exe; public string path; public string title; public string cls;
        public int x, y, w, h; public bool minimized, maximized; public int z;
    }

    static partial class Program
    {
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        static readonly object CaptureLock = new object();
        // What the model has been given of each display, in full resolution: before a click its target must still look so.
        static readonly Dictionary<int, KnownPicture> Known = new Dictionary<int, KnownPicture>();
        static readonly Dictionary<long, Native.WINDOWPLACEMENT> Hidden = new Dictionary<long, Native.WINDOWPLACEMENT>();
        static readonly Dictionary<int, string> ExeCache = new Dictionary<int, string>();
        static bool selfElevated;

        [STAThread]
        static int Main(string[] args)
        {
            // Physical pixels everywhere: screenshots, window rectangles and input use the same frame.
            try { if (!Native.SetProcessDpiAwarenessContext(new IntPtr(-4))) Native.SetProcessDPIAware(); }
            catch { try { Native.SetProcessDPIAware(); } catch { } }
            selfElevated = IsElevated(Process.GetCurrentProcess().Id);
            var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            stdout.AutoFlush = true;
            // What this engine can do (contract: client.mjs).
            Emit(Obj("ready", true, "protocol", 2, "platform", "win32", "scope", "screen",
                "can", Obj("elements", true, "settle", true, "hideOthers", true, "userInput", false, "clipboard", true, "background", false),
                "pid", Process.GetCurrentProcess().Id, "elevated", selfElevated));
            string line;
            while ((line = stdin.ReadLine()) != null)
            {
                if (line.Trim().Length == 0) continue;
                object id = null;
                Dictionary<string, object> answer;
                try
                {
                    var req = Json.Deserialize<Dictionary<string, object>>(line);
                    req.TryGetValue("id", out id);
                    answer = Handle(req);
                    answer["ok"] = true;
                }
                catch (Exception e)
                {
                    answer = new Dictionary<string, object> { { "ok", false }, { "error", e.Message } };
                }
                answer["id"] = id;
                Emit(answer);
            }
            // Void Code went away: give back every window this engine put aside.
            Arm(false);
            RestoreWindows(new List<long>(Hidden.Keys));
            return 0;
        }

        static StreamWriter stdout;
        static readonly object OutLock = new object();
        static void Emit(Dictionary<string, object> message)
        {
            var line = Json.Serialize(message);
            lock (OutLock) stdout.WriteLine(line);
        }

        // ---- the person's Esc key ----
        // While the model has the screen, Esc is a Windows hot key of this engine: pressing it stops the
        // session (and the key goes nowhere else). When the model itself sends Esc, the hot key is set aside
        // for that moment, so the model's key reaches the app and never counts as a stop.
        static Thread hotkeyThread;
        static uint hotkeyThreadId;
        static readonly AutoResetEvent HotkeyDone = new AutoResetEvent(false);
        const uint MsgSuspend = Native.WM_APP + 1, MsgResume = Native.WM_APP + 2;
        const int HotkeyId = 0x7643;
        // Set by the person's Esc: typing, held keys and drags that are still running end at their next step, so
        // nothing reaches the window the person turns to after stopping. A new takeover (arm on) clears it.
        static volatile bool stopRequested;

        static void ThrowIfStopped()
        {
            if (stopRequested) throw new Exception("stopped by the user (Esc)");
        }

        // Sleeps up to ms, but wakes as soon as Esc is pressed.
        static void PauseUnlessStopped(int ms)
        {
            int until = Environment.TickCount + ms;
            while (!stopRequested)
            {
                int left = until - Environment.TickCount;
                if (left <= 0) return;
                Thread.Sleep(Math.Min(left, 20));
            }
        }

        static void Arm(bool on)
        {
            if (on) stopRequested = false;
            if (on) WarmElements();
            else Unwatch(true);
            if (on && hotkeyThread == null)
            {
                var started = new ManualResetEvent(false);
                hotkeyThread = new Thread(() =>
                {
                    Native.MSG msg;
                    Native.PeekMessage(out msg, IntPtr.Zero, 0, 0, 0); // gives this thread its message queue
                    hotkeyThreadId = Native.GetCurrentThreadId();
                    bool registered = Native.RegisterHotKey(IntPtr.Zero, HotkeyId, Native.MOD_NOREPEAT, 0x1B);
                    started.Set();
                    while (Native.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
                    {
                        if (msg.message == Native.WM_HOTKEY && msg.wParam.ToInt32() == HotkeyId)
                        {
                            stopRequested = true;
                            Emit(new Dictionary<string, object> { { "event", "escape" } });
                        }
                        else if (msg.message == MsgSuspend)
                        {
                            if (registered) Native.UnregisterHotKey(IntPtr.Zero, HotkeyId);
                            registered = false;
                            HotkeyDone.Set();
                        }
                        else if (msg.message == MsgResume)
                        {
                            if (!registered) registered = Native.RegisterHotKey(IntPtr.Zero, HotkeyId, Native.MOD_NOREPEAT, 0x1B);
                            HotkeyDone.Set();
                        }
                    }
                    if (registered) Native.UnregisterHotKey(IntPtr.Zero, HotkeyId);
                }) { IsBackground = true, Name = "esc-hotkey" };
                hotkeyThread.Start();
                started.WaitOne(2000);
            }
            else if (!on && hotkeyThread != null)
            {
                Native.PostThreadMessage(hotkeyThreadId, Native.WM_QUIT, IntPtr.Zero, IntPtr.Zero);
                hotkeyThread.Join(2000);
                hotkeyThread = null;
            }
        }

        // Runs `send` with the Esc hot key set aside when the keys include Esc.
        static void WithEscFree(List<ushort> keys, Action send)
        {
            bool pause = hotkeyThread != null && keys.Contains(0x1B);
            if (pause)
            {
                Native.PostThreadMessage(hotkeyThreadId, MsgSuspend, IntPtr.Zero, IntPtr.Zero);
                HotkeyDone.WaitOne(1000);
            }
            try { send(); }
            finally
            {
                if (pause)
                {
                    Thread.Sleep(30); // let the key-up arrive before the hot key is back
                    Native.PostThreadMessage(hotkeyThreadId, MsgResume, IntPtr.Zero, IntPtr.Zero);
                    HotkeyDone.WaitOne(1000);
                }
            }
        }

        // ---- request helpers ----

        static string Str(Dictionary<string, object> r, string key, string fallback)
        {
            object v; return r.TryGetValue(key, out v) && v != null ? Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture) : fallback;
        }
        static double Num(Dictionary<string, object> r, string key, double fallback)
        {
            object v; return r.TryGetValue(key, out v) && v != null ? Convert.ToDouble(v, System.Globalization.CultureInfo.InvariantCulture) : fallback;
        }
        static int Int(Dictionary<string, object> r, string key, int fallback) { return (int)Math.Round(Num(r, key, fallback)); }
        static bool Bool(Dictionary<string, object> r, string key) { object v; return r.TryGetValue(key, out v) && v is bool && (bool)v; }
        static List<long> Longs(Dictionary<string, object> r, string key)
        {
            var list = new List<long>();
            object v;
            if (r.TryGetValue(key, out v) && v is System.Collections.IEnumerable && !(v is string))
                foreach (var item in (System.Collections.IEnumerable)v) list.Add(Convert.ToInt64(item, System.Globalization.CultureInfo.InvariantCulture));
            return list;
        }
        // [[x, y, width, height], ...]
        static List<Rectangle> Rectangles(Dictionary<string, object> r, string key)
        {
            var list = new List<Rectangle>();
            object v;
            if (!r.TryGetValue(key, out v) || !(v is System.Collections.IEnumerable)) return list;
            foreach (var item in (System.Collections.IEnumerable)v)
            {
                var n = Longs(new Dictionary<string, object> { { "n", item } }, "n");
                if (n.Count == 4) list.Add(new Rectangle((int)n[0], (int)n[1], (int)n[2], (int)n[3]));
            }
            return list;
        }
        static Dictionary<string, object> Obj(params object[] kv)
        {
            var d = new Dictionary<string, object>();
            for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
            return d;
        }

        static Dictionary<string, object> Handle(Dictionary<string, object> r)
        {
            string cmd = Str(r, "cmd", "");
            switch (cmd)
            {
                case "ping": return Obj("pong", true);
                case "arm": Arm(Bool(r, "on")); return Obj("armed", hotkeyThread != null);
                case "screens": return Obj("screens", Screens());
                case "capture": return Capture(r);
                case "give": return Give(r);
                case "zoom": return Zoom(r);
                case "patch": return Patch(r);
                case "settle": return Settle(r);
                case "elements": return Elements(r);
                case "locate": return Locate(r);
                case "cursor": { Native.POINT p; Native.GetCursorPos(out p); return Obj("x", p.X, "y", p.Y); }
                case "move":
                {
                    int x = Int(r, "x", 0), y = Int(r, "y", 0);
                    Unwatch(false, new Point(x, y));
                    MoveTo(x, y);
                    return Obj();
                }
                case "click": return Click(r);
                case "button": Button(Str(r, "button", "left"), Str(r, "action", "down")); return Obj();
                case "drag": Drag(r); return Obj();
                case "scroll": return Scroll(r);
                case "type": TypeText(Str(r, "text", ""), Int(r, "delayMs", 0)); return Obj();
                case "key": KeyCombo(Str(r, "combo", ""), Math.Max(1, Int(r, "repeat", 1)), Int(r, "holdMs", 0)); return Obj();
                case "keydown": KeysDown(Str(r, "combo", "")); return Obj();
                case "keyup": KeysUp(Str(r, "combo", "")); return Obj();
                case "windows": return Obj("windows", ListWindows(Bool(r, "all")));
                case "at": return Obj("window", Describe(RootAt(Int(r, "x", 0), Int(r, "y", 0)), 0));
                case "foreground": return Obj("window", Describe(Native.GetForegroundWindow(), 0));
                case "hide": return Obj("hidden", HideWindows(Longs(r, "hwnds")));
                case "restore": return Obj("restored", RestoreWindows(Longs(r, "hwnds")));
                case "minimize": return Obj("minimized", MinimizeWindows(Longs(r, "hwnds")));
                case "activate": return Obj("activated", Activate(new IntPtr(Convert.ToInt64(Num(r, "hwnd", 0)))));
                case "launch": return Obj("pid", Launch(Str(r, "target", ""), Str(r, "args", "")));
                case "apps": return Obj("apps", StartMenuApps());
                case "icon": return Obj("data", OnSta(() => IconPng(Str(r, "target", ""), Math.Max(16, Math.Min(256, Int(r, "size", 64))))));
                case "clipboard-get": return Obj("text", ClipboardGet());
                case "clipboard-set": ClipboardSet(Str(r, "text", "")); return Obj();
                case "ancestor-env": return AncestorEnv(Int(r, "pid", 0), Str(r, "name", ""), Math.Max(1, Math.Min(10, Int(r, "depth", 6))));
                default: throw new Exception("unknown command: " + cmd);
            }
        }

        // ---- displays and screenshots ----

        static List<object> Screens()
        {
            var list = new List<object>();
            var all = Screen.AllScreens;
            for (int i = 0; i < all.Length; i++)
            {
                var b = all[i].Bounds;
                list.Add(Obj("index", i, "name", all[i].DeviceName, "primary", all[i].Primary, "scale", ScaleOf(b), "x", b.X, "y", b.Y, "w", b.Width, "h", b.Height));
            }
            return list;
        }

        // How much larger than 96 dpi a display draws (1.5 = 150 %).
        static double ScaleOf(Rectangle bounds)
        {
            try
            {
                var monitor = Native.MonitorFromPoint(new Native.POINT { X = bounds.X + bounds.Width / 2, Y = bounds.Y + bounds.Height / 2 }, 2);
                uint x, y;
                if (Native.GetDpiForMonitor(monitor, 0, out x, out y) == 0 && x > 0) return x / 96.0;
            }
            catch { }
            return 1;
        }

        static Rectangle ScreenBounds(int index)
        {
            var all = Screen.AllScreens;
            if (index < 0 || index >= all.Length) throw new Exception("no display " + index);
            return all[index].Bounds;
        }

        static Bitmap Grab(Rectangle area)
        {
            var bmp = new Bitmap(area.Width, area.Height, PixelFormat.Format24bppRgb);
            using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(area.X, area.Y, 0, 0, area.Size, CopyPixelOperation.SourceCopy);
            return bmp;
        }

        static string Jpeg(Bitmap bmp, int quality)
        {
            var codec = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.FormatID == ImageFormat.Jpeg.Guid);
            var ps = new EncoderParameters(1);
            ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
            using (var ms = new MemoryStream())
            {
                bmp.Save(ms, codec, ps);
                return Convert.ToBase64String(ms.ToArray());
            }
        }

        static Bitmap Scale(Bitmap src, int w, int h)
        {
            if (src.Width == w && src.Height == h) return (Bitmap)src.Clone();
            var dst = new Bitmap(w, h, PixelFormat.Format24bppRgb);
            using (var g = Graphics.FromImage(dst))
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.CompositingQuality = CompositingQuality.HighSpeed;
                g.DrawImage(src, new Rectangle(0, 0, w, h));
            }
            return dst;
        }

        static Dictionary<string, object> Capture(Dictionary<string, object> r)
        {
            int index = Int(r, "display", 0);
            var area = ScreenBounds(index);
            int w = Int(r, "width", area.Width), h = Int(r, "height", area.Height);
            lock (CaptureLock)
            {
                // Only whether it works: no model gets it, so it changes nothing here.
                if (Bool(r, "test"))
                    using (var look = Grab(area)) return Obj("data", Encode(look, w, h, r), "width", w, "height", h);
                var known = KnownOf(index);
                known.Seen(Int(r, "seen", 0));
                var full = Grab(area);
                int hold = Int(r, "hold", 0);
                var changed = hold > 0 && Bool(r, "changes") ? known.Compare(hold, full, Int(r, "after", 0)) : null;
                if (changed != null)
                {
                    var regions = new List<object>();
                    foreach (var region in changed) regions.Add(new[] { area.X + region.X, area.Y + region.Y, region.Width, region.Height });
                    return Obj("changed", regions, "width", w, "height", h, "x", area.X, "y", area.Y, "screenWidth", area.Width, "screenHeight", area.Height);
                }
                if (hold > 0) known.Hold(hold, full);
                else known.Take(full);
                return Obj("data", Encode(full, w, h, r), "width", w, "height", h, "x", area.X, "y", area.Y, "screenWidth", area.Width, "screenHeight", area.Height);
            }
        }

        static KnownPicture KnownOf(int index)
        {
            KnownPicture known;
            if (!Known.TryGetValue(index, out known)) Known[index] = known = new KnownPicture();
            return known;
        }

        static string Encode(Bitmap picture, int w, int h, Dictionary<string, object> r)
        {
            using (var small = Scale(picture, w, h)) return Jpeg(small, Int(r, "quality", 75));
        }

        // What the model gets of the picture `capture` just compared: parts, each [x, y, w, h] on the screen and then the
        // size it is drawn in, or without any all of it.
        static Dictionary<string, object> Give(Dictionary<string, object> r)
        {
            int index = Int(r, "display", 0);
            var area = ScreenBounds(index);
            var areas = new List<Rectangle>();
            var sizes = new List<Size>();
            object named;
            if (r.TryGetValue("parts", out named) && named is System.Collections.IEnumerable)
                foreach (var part in (System.Collections.IEnumerable)named)
                {
                    var n = Longs(new Dictionary<string, object> { { "n", part } }, "n");
                    if (n.Count != 6 || n[4] < 1 || n[5] < 1) throw new Exception("a part is [x, y, w, h, width, height]");
                    areas.Add(new Rectangle((int)n[0] - area.X, (int)n[1] - area.Y, (int)n[2], (int)n[3]));
                    sizes.Add(new Size((int)n[4], (int)n[5]));
                }
            if (areas.Count == 0) sizes.Add(new Size(Int(r, "width", area.Width), Int(r, "height", area.Height)));
            lock (CaptureLock)
            {
                var parts = KnownOf(index).Give(Int(r, "hold", 0), areas);
                try
                {
                    var pictures = new List<object>();
                    for (int i = 0; i < parts.Count; i++) pictures.Add(Encode(parts[i], sizes[i].Width, sizes[i].Height, r));
                    return Obj("pictures", pictures);
                }
                finally { foreach (var part in parts) part.Dispose(); }
            }
        }

        static Dictionary<string, object> Zoom(Dictionary<string, object> r)
        {
            int x0 = Int(r, "x0", 0), y0 = Int(r, "y0", 0), x1 = Int(r, "x1", 0), y1 = Int(r, "y1", 0);
            int w = Int(r, "width", x1 - x0), h = Int(r, "height", y1 - y0);
            var area = Rectangle.FromLTRB(Math.Min(x0, x1), Math.Min(y0, y1), Math.Max(x0, x1), Math.Max(y0, y1));
            if (area.Width < 1 || area.Height < 1) throw new Exception("empty region");
            using (var shot = Grab(area))
            using (var scaled = Scale(shot, Math.Max(1, w), Math.Max(1, h)))
                return Obj("data", Jpeg(scaled, Int(r, "quality", 80)), "width", scaled.Width, "height", scaled.Height);
        }

        // Compares a 9×9 patch around a point (physical pixels) with what the model has seen of the display.
        static Dictionary<string, object> Patch(Dictionary<string, object> r)
        {
            int x = Int(r, "x", 0), y = Int(r, "y", 0), index = Int(r, "display", 0);
            lock (CaptureLock)
            {
                var known = KnownOf(index);
                known.Seen(Int(r, "seen", 0));
                var area = ScreenBounds(index);
                var spot = known.Around(x - area.X, y - area.Y);
                if (spot.IsEmpty) return Obj("known", false);
                using (var now = Grab(new Rectangle(area.X + spot.X, area.Y + spot.Y, spot.Width, spot.Height)))
                {
                    // JPEG noise and cursor blink stay far below the limit.
                    double average = known.Difference(spot, now);
                    return Obj("known", true, "same", average < 24, "difference", Math.Round(average, 1));
                }
            }
        }

        // ---- waiting until the screen is quiet ----
        // Settle.cs decides; here is what it looks at: the windows of the app in front (its menus and dialogs are
        // windows of their own), or with "whole" the display. "ignore" are parts of the screen, "ignoreWindows" windows
        // that are left out: Void Code's own marks move all the time when pictures show them. Esc ends it.

        static Dictionary<string, object> Settle(Dictionary<string, object> r)
        {
            ThrowIfStopped();
            var display = ScreenBounds(Int(r, "display", 0));
            bool whole = Bool(r, "whole");
            var ignore = Rectangles(r, "ignore");
            var ignoreWindows = new HashSet<long>(Longs(r, "ignoreWindows"));
            var pixels = new int[display.Width * display.Height];
            var clock = Stopwatch.StartNew();
            using (var shot = new Bitmap(display.Width, display.Height, PixelFormat.Format32bppRgb))
            {
                var result = Settling.Run(
                    () => LookAt(display, whole, ignore, ignoreWindows, shot, pixels),
                    () => clock.ElapsedMilliseconds,
                    ms => { PauseUnlessStopped(ms); ThrowIfStopped(); },
                    Int(r, "firstMs", 250), Int(r, "quietMs", 120), Math.Min(10000, Int(r, "timeoutMs", 2000)), 40);
                var regions = new List<object>();
                foreach (var region in result.Regions) regions.Add(new[] { display.X + region.X, display.Y + region.Y, region.Width, region.Height });
                return Obj("changed", result.Changed, "settled", result.Settled, "ms", clock.ElapsedMilliseconds, "regions", regions);
            }
        }

        static ScreenLook LookAt(Rectangle display, bool whole, List<Rectangle> ignore, HashSet<long> ignoreWindows, Bitmap shot, int[] pixels)
        {
            var windows = new Dictionary<long, Rectangle>();
            var ignored = new List<Rectangle>();
            Func<Rectangle, Rectangle> onDisplay = part =>
            {
                part.Intersect(display);
                part.Offset(-display.X, -display.Y);
                return part.Width > 0 && part.Height > 0 ? part : Rectangle.Empty;
            };
            foreach (var part in ignore) ignored.Add(onDisplay(part));

            var front = Native.GetForegroundWindow();
            uint frontPid;
            Native.GetWindowThreadProcessId(front, out frontPid);
            // A Store app's window belongs to its frame, its menus to the app.
            var path = frontPid != 0 ? ExePath((int)frontPid) : null;
            int appPid = path != null ? AppPid(front, (int)frontPid, Path.GetFileName(path)) : (int)frontPid;
            Native.EnumWindows((hwnd, l) =>
            {
                if (!Native.IsWindowVisible(hwnd) || Native.IsIconic(hwnd)) return true;
                uint pid;
                Native.GetWindowThreadProcessId(hwnd, out pid);
                bool own = ignoreWindows.Contains(hwnd.ToInt64());
                if (!own && (whole || pid == 0 || (pid != frontPid && pid != appPid))) return true;
                if (Cloaked(hwnd)) return true;
                var part = onDisplay(FrameOf(hwnd));
                if (part.IsEmpty) return true;
                if (own) ignored.Add(part);
                else windows[hwnd.ToInt64()] = part;
                return true;
            }, IntPtr.Zero);

            var area = Settling.Area(windows, display.Size);
            using (var g = Graphics.FromImage(shot)) g.CopyFromScreen(display.X + area.X, display.Y + area.Y, area.X, area.Y, area.Size, CopyPixelOperation.SourceCopy);
            var data = shot.LockBits(area, ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
            try
            {
                for (int y = 0; y < area.Height; y++) Marshal.Copy(new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride), pixels, y * area.Width, area.Width);
            }
            finally { shot.UnlockBits(data); }
            return Settling.Shrink(pixels, area, display.Size, windows, ignored);
        }

        // ---- mouse ----

        // Goes along with every event of the mouse this engine sends, so that MouseHook knows its own: "vo" and the process.
        static readonly IntPtr OwnMouse = new IntPtr(0x766F0000 | (Process.GetCurrentProcess().Id & 0xFFFF));

        static Native.INPUT MouseInput(uint flags, int dx, int dy, int data)
        {
            var i = new Native.INPUT { type = Native.INPUT_MOUSE };
            i.U.mi = new Native.MOUSEINPUT { dx = dx, dy = dy, mouseData = data, dwFlags = flags, dwExtraInfo = OwnMouse };
            return i;
        }

        static void Send(params Native.INPUT[] inputs)
        {
            if (inputs.Length == 0) return;
            uint sent = Native.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Native.INPUT)));
            if (sent != inputs.Length)
                throw new Exception("Windows refused the input (" + Marshal.GetLastWin32Error() + "). An app running as administrator, or the lock screen, blocks it.");
        }

        static void MoveTo(int x, int y)
        {
            // Absolute coordinates over the whole virtual desktop, 0..65535.
            int vx = Native.GetSystemMetrics(76), vy = Native.GetSystemMetrics(77);
            int vw = Math.Max(1, Native.GetSystemMetrics(78) - 1), vh = Math.Max(1, Native.GetSystemMetrics(79) - 1);
            int nx = (int)Math.Round((x - vx) * 65535.0 / vw), ny = (int)Math.Round((y - vy) * 65535.0 / vh);
            Send(MouseInput(Native.MOUSEEVENTF_MOVE | Native.MOUSEEVENTF_ABSOLUTE | Native.MOUSEEVENTF_VIRTUALDESK, nx, ny, 0));
            // SendInput rounds; put the pointer exactly where asked.
            Native.SetCursorPos(x, y);
        }

        static uint[] ButtonFlags(string button)
        {
            switch (button)
            {
                case "right": return new[] { Native.MOUSEEVENTF_RIGHTDOWN, Native.MOUSEEVENTF_RIGHTUP };
                case "middle": return new[] { Native.MOUSEEVENTF_MIDDLEDOWN, Native.MOUSEEVENTF_MIDDLEUP };
                default: return new[] { Native.MOUSEEVENTF_LEFTDOWN, Native.MOUSEEVENTF_LEFTUP };
            }
        }

        static void Button(string button, string action)
        {
            var f = ButtonFlags(button);
            if (action != "up") ThrowIfStopped();
            Unwatch(false);
            ownDown = action != "up";
            Send(MouseInput(action == "up" ? f[1] : f[0], 0, 0, 0));
        }

        const int TakesClickMs = 1000, RestsMs = 150;
        const int Astray = UserPointer.Astray;

        // The pointer while the engine borrows it, and the hook that goes with it: from before it is taken until the user has it
        // back. After a click it can stay on the button for as long as the user does not touch the mouse. The hook costs nothing
        // then, and it ends with what the user does next.
        static UserPointer borrowed;
        static MouseHook watch;
        static readonly Stopwatch Since = Stopwatch.StartNew();
        static bool? names; // what the last one knew of the user's mouse

        static UserPointer Watch()
        {
            if (borrowed != null && borrowed.Begin())
            {
                watch.Renew();
                return borrowed;
            }
            Unwatch(false);
            borrowed = new UserPointer(Pointer, ToUser, UserHolds, () => Since.ElapsedMilliseconds) { Names = names };
            watch = new MouseHook(borrowed);
            return borrowed;
        }

        /// back: the user gets the pointer, and the hook ends by itself; otherwise it stays, because the place is what was asked
        /// for (mouse_move, a drag). to: the pointer goes there first, so that it is not on the last button without the hook.
        static void Unwatch(bool back, Point? to = null)
        {
            if (borrowed == null) return;
            Settle(borrowed);
            if (back)
            {
                borrowed.GiveBack();
                return;
            }
            borrowed.Leave(to);
            watch.Dispose();
            names = borrowed.Names;
            borrowed = null;
        }

        /// Does something with the pointer and says where it is again when the user used the mouse meanwhile. It is put back here
        /// and not by the service, because the hand goes on moving until its answer has come. back: he is using the mouse, so he
        /// gets it in any case.
        static Dictionary<string, object> Borrowing(Dictionary<string, object> r, Func<UserPointer, string> work)
        {
            ThrowIfStopped();
            var user = Watch();
            string not;
            try { not = work(user); }
            catch (Exception) { Unwatch(true); throw; }
            Settle(user);
            object there = null;
            bool back = Bool(r, "back"), rests = user.Rests();
            if (back && rests)
            {
                // An app may still ask where the pointer is when it gets the press.
                Thread.Sleep(10);
                user.GiveBack();
            }
            if (back || !rests && user.Moved)
            {
                var at = Pointer();
                there = Obj("x", at.X, "y", at.Y);
            }
            return Obj("pressed", not == null, "reason", not, "heldMs", user.HeldMs, "user", there);
        }

        /// Nothing was pressed: "window" when another one than the one that was meant (hwnd) is at the point now, "busy" when
        /// its app does not take the click, "late" when it does again after a while (what is at the point may have changed since
        /// it was checked), "user" when the user pressed a button of the mouse just then, "moved" when something keeps taking
        /// the pointer away. No reason when it was pressed. user: where the pointer is again, when the user used it meanwhile.
        /// made: how many presses; of a double click only the first when the user pressed in between or something opened there.
        static Dictionary<string, object> Click(Dictionary<string, object> r)
        {
            int made = 0;
            var answer = Borrowing(r, user =>
            {
                string not = ClickFor(user, r, out made);
                // Also when keys were held with the click: they are up again by now, and the user's click goes on without them.
                if (not == "user") UntilLetGo(user);
                return not;
            });
            answer["made"] = made;
            return answer;
        }

        /// What the user pressed meanwhile comes first.
        static void Settle(UserPointer user) { while (user.Owes) Thread.Sleep(1); }

        /// Windows keeps the pointer on the screens by itself.
        static void ToUser(Point at) { Native.SetCursorPos(at.X, at.Y); }

        static string ClickFor(UserPointer user, Dictionary<string, object> r, out int made)
        {
            made = 0;
            int x = Int(r, "x", 0), y = Int(r, "y", 0), count = Math.Max(1, Int(r, "count", 1));
            string mods = Str(r, "modifiers", "");
            // In the middle of a drag, or of a click of the user's own.
            if (UserHolds()) return "user";
            long meant = Convert.ToInt64(Num(r, "hwnd", 0));
            bool rests;
            // An app can be busy for long: until it answers the user has the pointer.
            string not = meant == 0 ? null : mods.Length > 0 ? InTheWay(meant, x, y, out rests) : TakesInput(meant);
            if (not != null) return not;
            if (mods.Length > 0) KeysDown(mods);
            try
            {
                string button = Str(r, "button", "left");
                if ((not = PressOn(user, meant, x, y, button)) != null) return not;
                for (made = 1; made < count; made++)
                {
                    Thread.Sleep(45);
                    ThrowIfStopped();
                    // What the first press opened there does not get the second one.
                    if (meant != 0 && !InFront(meant, x, y)) break;
                    bool done = false;
                    for (int tries = 0; tries < 3 && !done; tries++)
                    {
                        var look = Press(user, x, y, button, at => Near(at, x, y) && (meant == 0 || InFront(meant, x, y)) && Near(Pointer(), x, y), again: true);
                        if (look.Theirs) break;
                        done = !look.Held;
                    }
                    if (!done) break;
                }
            }
            finally { if (mods.Length > 0) KeysUp(mods); }
            return null;
        }

        static Point Pointer() { Native.POINT p; return Native.GetCursorPos(out p) ? new Point(p.X, p.Y) : Point.Empty; }

        // The model holds a button itself (left_mouse_down).
        static bool ownDown;

        /// The user has a button of the mouse down.
        static bool UserHolds()
        {
            if (ownDown) return false;
            foreach (int button in new[] { 1, 2, 4, 5, 6 }) if (Native.GetAsyncKeyState(button) < 0) return true;
            return false;
        }

        static void UntilLetGo(UserPointer user)
        {
            for (var clock = Stopwatch.StartNew(); (UserHolds() || user.JustPressed) && clock.ElapsedMilliseconds < TakesClickMs; Thread.Sleep(5)) ThrowIfStopped();
        }

        /// Null when the app takes input, "late" when it did not at first.
        static string TakesInput(long hwnd)
        {
            bool waited = false;
            for (var clock = Stopwatch.StartNew(); !Listens(hwnd); Thread.Sleep(20))
            {
                ThrowIfStopped();
                if (clock.ElapsedMilliseconds >= TakesClickMs) return "busy";
                waited = true;
            }
            return waited ? "late" : null;
        }

        /// Why a click meant for a window would not get there, looked at last of all: a dialog can have opened there since the
        /// click was checked. A busy app keeps the click and gives it to whatever is there when it gets to it, and while it
        /// builds a dialog it still answers, so it has to rest as well. Some never do (videos, games): those only answer.
        static string InTheWay(long hwnd, int x, int y, out bool rests)
        {
            rests = false;
            string not = TakesInput(hwnd);
            if (not != null) return not;
            uint thread = ThreadOf(hwnd);
            for (var clock = Stopwatch.StartNew(); !(rests = !Busy.Now(thread)) && clock.ElapsedMilliseconds < RestsMs; ) Thread.Sleep(1);
            if (!Listens(hwnd)) return "busy";
            return InFront(hwnd, x, y) ? null : "window";
        }

        /// Presses and lets go when nothing is in the way. Windows can take many milliseconds to accept a press, enough for a
        /// dialog to open. It shows every press to a mouse hook right before it hands it over: that is where the last look
        /// belongs, and there the press can still be taken back. While it waits until the app rests, the pointer is there
        /// already, so that the app has noticed it, but the user's mouse is free: a move or a press of his takes the pointer
        /// back (UserPointer).
        static string PressOn(UserPointer user, long hwnd, int x, int y, string button)
        {
            uint thread = hwnd == 0 ? 0 : ThreadOf(hwnd);
            string why = "window"; // something there comes and goes
            for (int again = 0; ; again++)
            {
                ThrowIfStopped();
                // The place of a press of the user is taken, and an app has had a moment to ask for it.
                for (var clock = Stopwatch.StartNew(); user.JustPressed && clock.ElapsedMilliseconds < TakesClickMs; Thread.Sleep(5)) ThrowIfStopped();
                bool put;
                if (!user.Take(new Point(x, y), out put)) return "user";
                if (put) Thread.Sleep(15);
                bool rests = false;
                var not = hwnd == 0 ? null : InTheWay(hwnd, x, y, out rests);
                if (not != null) return not;
                if (again >= 10) return why;
                // An app that is at work each time (a video, a game) gets its press while it works.
                bool resting = rests && again < 5, astray = false;
                // Where the pointer is comes last: Windows takes the place that it has after this look, and that takes a while.
                var look = Press(user, x, y, button, at => Near(at, x, y) && !(resting && Busy.Now(thread)) && (hwnd == 0 || InFront(hwnd, x, y)) && !(astray = !Near(Pointer(), x, y)));
                if (!look.Held) return null;
                if (look.Theirs) return "user";
                why = astray || look.Missed ? "moved" : "window";
            }
        }

        const int StaysMs = 30;

        static LastLook Press(UserPointer user, int x, int y, string button, Func<Point, bool> free, bool again = false)
        {
            var f = ButtonFlags(button);
            int key = button == "right" ? 2 : button == "middle" ? 4 : 1;
            return Press(user, x, y, new[] { MouseInput(f[0], 0, 0, 0), MouseInput(f[1], 0, 0, 0) }, key, free, again);
        }

        /// One press and its letting go (or, without a key, one turn of the wheel), while the user's mouse is held still
        /// (LastLook). A pointer that had to be put back has to stay for a moment: the app notices it, and it shows whether a
        /// program takes it away again without a mouse (SetCursorPos), which no hook can hold back. Then nothing is pressed.
        /// again: right after the press before.
        static LastLook Press(UserPointer user, int x, int y, Native.INPUT[] inputs, int key, Func<Point, bool> free, bool again)
        {
            var clock = Stopwatch.StartNew();
            var look = new LastLook(free, () => clock.ElapsedMilliseconds, () => LetGo(key));
            user.Press(look);
            try
            {
                bool put;
                if (!user.Take(new Point(x, y), out put)) look.GiveWay();
                else if (put && !again && !Stays(x, y)) look.Miss();
                else
                {
                    try { Send(inputs); }
                    catch (Exception) { if (!look.Held) throw; }
                    // An app may still ask where the pointer is when it gets the press.
                    if (key != 0 && !look.Held && user.Moved) Thread.Sleep(10);
                }
            }
            finally
            {
                look.Release();
                user.Press(null);
            }
            user.HeldMs = Math.Max(user.HeldMs, look.HeldMs);
            return look;
        }

        /// Waits until Windows has handed over the letting go: only then the button counts as up.
        static void LetGo(int key)
        {
            for (var clock = Stopwatch.StartNew(); key != 0 && Native.GetAsyncKeyState(key) < 0 && clock.ElapsedMilliseconds < 30; ) Thread.Yield();
        }

        static bool Stays(int x, int y) { Thread.Sleep(StaysMs); return Near(Pointer(), x, y); }

        /// Whether the window has that spot and takes clicks: while it shows a dialog of its own, it does not.
        static bool InFront(long hwnd, int x, int y) { return RootAt(x, y).ToInt64() == hwnd && UiaSource.Enabled(hwnd); }

        static bool Near(Point at, int x, int y) { return Math.Abs(at.X - x) <= Astray && Math.Abs(at.Y - y) <= Astray; }

        /// Asks user about every mouse event for as long as it exists. It ends with what the user does after the engine is done
        /// (UserPointer.Over), and Windows takes it away with this process, however that ends. It asks on the thread that wanted it, which
        /// has to take messages meanwhile: on the one that presses, a press once got through without an answer.
        class MouseHook : IDisposable
        {
            readonly UserPointer user;
            readonly Native.HookProc proc; // kept: Windows calls it, and nothing else would hold it
            readonly ManualResetEvent ready = new ManualResetEvent(false);
            readonly Thread thread;
            readonly AutoResetEvent renewed = new AutoResetEvent(false);
            const uint MsgRenew = Native.WM_APP + 3;
            uint id;
            int ended;

            public MouseHook(UserPointer user)
            {
                this.user = user;
                proc = Asked;
                thread = new Thread(Run) { IsBackground = true, Name = "mouse-hook", Priority = ThreadPriority.Highest };
                thread.Start();
                ready.WaitOne();
            }

            void Run()
            {
                Native.MSG msg;
                Native.PeekMessage(out msg, IntPtr.Zero, 0, 0, 0); // creates the queue that WM_QUIT goes to
                id = Native.GetCurrentThreadId();
                var hook = Hook();
                ready.Set();
                while (Native.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
                {
                    if (msg.message != MsgRenew) continue;
                    var next = Hook();
                    if (next != IntPtr.Zero)
                    {
                        if (hook != IntPtr.Zero) Native.UnhookWindowsHookEx(hook);
                        hook = next;
                    }
                    renewed.Set();
                }
                if (hook != IntPtr.Zero) Native.UnhookWindowsHookEx(hook);
                // An event that Windows was just asking about: without an answer it would be lost.
                for (int i = 0; i < 5; i++, Thread.Sleep(1)) Native.PeekMessage(out msg, IntPtr.Zero, 0, 0, 0);
            }

            IntPtr Hook() { return Native.SetWindowsHookEx(14 /* WH_MOUSE_LL */, proc, Native.GetModuleHandle(null), 0); }

            /// Windows takes a hook away without a word when it answered too late a few times, as on a computer that stood
            /// still. This one can be there for hours, so everything the engine does begins with a new one.
            public void Renew()
            {
                if (Native.PostThreadMessage(id, MsgRenew, IntPtr.Zero, IntPtr.Zero)) renewed.WaitOne(1000);
            }

            IntPtr Asked(int code, IntPtr what, IntPtr info)
            {
                bool takes = false;
                try
                {
                    if (code >= 0)
                    {
                        var e = (Native.MOUSEHOOK)Marshal.PtrToStructure(info, typeof(Native.MOUSEHOOK));
                        takes = user.Takes(what.ToInt64(), Sender(what.ToInt64(), e), new Point(e.pt.X, e.pt.Y), at => Again(what.ToInt64(), e, at));
                        if (user.Over) End();
                    }
                }
                catch (Exception) { } // an error here would end the whole engine
                return takes ? new IntPtr(1) : Native.CallNextHookEx(IntPtr.Zero, code, what, info);
            }

            By Sender(long what, Native.MOUSEHOOK e)
            {
                // The first bit of the flags says that a program sent it.
                return UserPointer.Sender((e.flags & 1) != 0, unchecked((uint)e.dwExtraInfo.ToInt64()), unchecked((uint)OwnMouse.ToInt64()), what == Interlocked.Read(ref making));
            }

            long making;
            class Event { public long What; public Point At; public Native.INPUT Input; }
            readonly Queue<Event> taken = new Queue<Event>();
            bool makes;

            /// Has a button of the user, or a turn of the wheel, made again on a thread of its own. Not in a window that takes
            /// none from this program: there his own arrives, only with the place from before.
            bool Again(long what, Native.MOUSEHOOK e, Point at)
            {
                bool swapped = Native.GetSystemMetrics(23 /* SM_SWAPBUTTON */) != 0;
                uint flags;
                switch (what)
                {
                    case 0x201: flags = swapped ? Native.MOUSEEVENTF_RIGHTDOWN : Native.MOUSEEVENTF_LEFTDOWN; break;
                    case 0x204: flags = swapped ? Native.MOUSEEVENTF_LEFTDOWN : Native.MOUSEEVENTF_RIGHTDOWN; break;
                    case 0x202: flags = swapped ? Native.MOUSEEVENTF_RIGHTUP : Native.MOUSEEVENTF_LEFTUP; break;
                    case 0x205: flags = swapped ? Native.MOUSEEVENTF_LEFTUP : Native.MOUSEEVENTF_RIGHTUP; break;
                    case 0x207: flags = Native.MOUSEEVENTF_MIDDLEDOWN; break;
                    case 0x208: flags = Native.MOUSEEVENTF_MIDDLEUP; break;
                    case 0x20B: flags = 0x80 /* MOUSEEVENTF_XDOWN */; break;
                    case 0x20C: flags = 0x100 /* MOUSEEVENTF_XUP */; break;
                    case 0x20A: flags = Native.MOUSEEVENTF_WHEEL; break;
                    case 0x20E: flags = Native.MOUSEEVENTF_HWHEEL; break;
                    default: return false;
                }
                // His hand can want to go beyond the edge of the screen; the pointer stays on it.
                var screen = Screen.FromPoint(at).Bounds;
                uint pid;
                Native.GetWindowThreadProcessId(RootAt(Math.Max(screen.Left, Math.Min(at.X, screen.Right - 1)), Math.Max(screen.Top, Math.Min(at.Y, screen.Bottom - 1))), out pid);
                if (!selfElevated && (IsElevated((int)pid) || Says((int)pid, 26 /* TokenUIAccess: the on-screen keyboard */))) return false;
                var input = MouseInput(flags, 0, 0, e.mouseData >> 16);
                input.U.mi.dwExtraInfo = e.dwExtraInfo;
                lock (taken)
                {
                    taken.Enqueue(new Event { What = what, At = at, Input = input });
                    if (makes) return true;
                    makes = true;
                }
                try { new Thread(Make) { IsBackground = true, Name = "mouse-again", Priority = ThreadPriority.Highest }.Start(); }
                catch (Exception)
                {
                    // Nobody makes it: then it goes on as it is, and so does the next one.
                    lock (taken)
                    {
                        taken.Clear();
                        makes = false;
                    }
                    return false;
                }
                return true;
            }

            void Make()
            {
                for (;;)
                {
                    Event next;
                    lock (taken)
                    {
                        if (taken.Count == 0) { makes = false; return; }
                        next = taken.Dequeue();
                    }
                    for (var clock = Stopwatch.StartNew(); !user.Ready(next.At, clock.ElapsedMilliseconds > LastLook.HoldMs / 2); ) Thread.Sleep(1);
                    Interlocked.Exchange(ref making, next.What);
                    Native.SendInput(1, new[] { next.Input }, Marshal.SizeOf(typeof(Native.INPUT)));
                    Interlocked.Exchange(ref making, 0);
                    user.Made();
                }
            }

            /// Once: afterwards Windows may give the number of the thread to another one.
            void End() { if (Interlocked.Exchange(ref ended, 1) == 0) Native.PostThreadMessage(id, Native.WM_QUIT, IntPtr.Zero, IntPtr.Zero); }

            public void Dispose() { End(); thread.Join(); ready.Dispose(); renewed.Dispose(); }
        }

        static void Drag(Dictionary<string, object> r)
        {
            int fx = Int(r, "fromX", 0), fy = Int(r, "fromY", 0), tx = Int(r, "toX", 0), ty = Int(r, "toY", 0);
            int steps = Math.Max(4, Int(r, "steps", 12));
            Unwatch(false, new Point(fx, fy));
            MoveTo(fx, fy);
            Thread.Sleep(30);
            Send(MouseInput(Native.MOUSEEVENTF_LEFTDOWN, 0, 0, 0));
            Thread.Sleep(50);
            try
            {
                for (int i = 1; i <= steps; i++)
                {
                    ThrowIfStopped();
                    MoveTo(fx + (tx - fx) * i / steps, fy + (ty - fy) * i / steps);
                    Thread.Sleep(12);
                }
                Thread.Sleep(40);
            }
            finally { Send(MouseInput(Native.MOUSEEVENTF_LEFTUP, 0, 0, 0)); }
        }

        /// The wheel turns what is under the pointer, so it is borrowed for every step, and in between the user has it.
        static Dictionary<string, object> Scroll(Dictionary<string, object> r)
        {
            int x = Int(r, "x", 0), y = Int(r, "y", 0), amount = Math.Max(0, Math.Min(100, Int(r, "amount", 3)));
            string dir = Str(r, "direction", "down");
            string mods = Str(r, "modifiers", "");
            bool horizontal = dir == "left" || dir == "right";
            int sign = dir == "up" || dir == "right" ? 1 : -1;
            var turn = new[] { MouseInput(horizontal ? Native.MOUSEEVENTF_HWHEEL : Native.MOUSEEVENTF_WHEEL, 0, 0, sign * 120) };
            return Borrowing(r, user =>
            {
                bool put;
                if (user.Take(new Point(x, y), out put)) Thread.Sleep(10);
                if (mods.Length > 0) KeysDown(mods);
                try
                {
                    for (int i = 0; i < amount; i++)
                    {
                        for (int tries = 0; ; tries++)
                        {
                            ThrowIfStopped();
                            UntilLetGo(user);
                            if (UserHolds()) throw new Exception("The user is pressing a mouse button right now, so only " + i + " of " + amount + " steps were scrolled. Wait a moment, then try again.");
                            if (!Press(user, x, y, turn, 0, at => Near(at, x, y) && Near(Pointer(), x, y), true).Held) break;
                            if (tries >= 20) throw new Exception("Something keeps moving the mouse away, so only " + i + " of " + amount + " steps were scrolled. Try it once more.");
                        }
                        Thread.Sleep(8);
                    }
                }
                finally { if (mods.Length > 0) KeysUp(mods); }
                return null;
            });
        }

        // ---- keyboard ----

        static readonly Dictionary<string, ushort> Keys = BuildKeys();
        static readonly HashSet<ushort> Extended = new HashSet<ushort> { 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0x6F, 0x90, 0xA3, 0xA5, 0x2C };

        static Dictionary<string, ushort> BuildKeys()
        {
            var k = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase);
            Action<ushort, string[]> add = (vk, names) => { foreach (var n in names) k[n] = vk; };
            add(0x11, new[] { "ctrl", "control", "ctl", "control_l", "ctrl_l" });
            add(0x10, new[] { "shift", "shift_l" });
            add(0x12, new[] { "alt", "option", "alt_l", "menu_alt" });
            add(0x5B, new[] { "super", "win", "windows", "cmd", "command", "meta", "super_l", "meta_l" });
            add(0x0D, new[] { "return", "enter", "kp_enter" });
            add(0x1B, new[] { "escape", "esc" });
            add(0x09, new[] { "tab" });
            add(0x20, new[] { "space" });
            add(0x08, new[] { "backspace", "back_space" });
            add(0x2E, new[] { "delete", "del" });
            add(0x2D, new[] { "insert", "ins" });
            add(0x24, new[] { "home" });
            add(0x23, new[] { "end" });
            add(0x21, new[] { "pageup", "page_up", "prior", "pgup" });
            add(0x22, new[] { "pagedown", "page_down", "next", "pgdn" });
            add(0x25, new[] { "left" });
            add(0x26, new[] { "up" });
            add(0x27, new[] { "right" });
            add(0x28, new[] { "down" });
            add(0x14, new[] { "capslock", "caps_lock" });
            add(0x2C, new[] { "printscreen", "print", "prtsc" });
            add(0x5D, new[] { "apps", "contextmenu", "context_menu" });
            add(0x13, new[] { "pause" });
            add(0x90, new[] { "numlock", "num_lock" });
            add(0x91, new[] { "scrolllock", "scroll_lock" });
            add(0xAD, new[] { "volumemute", "audiomute", "xf86audiomute" });
            add(0xAE, new[] { "volumedown", "audiolowervolume", "xf86audiolowervolume" });
            add(0xAF, new[] { "volumeup", "audioraisevolume", "xf86audioraisevolume" });
            add(0xB3, new[] { "mediaplaypause", "audioplay", "xf86audioplay" });
            add(0xBB, new[] { "plus" });
            add(0xBD, new[] { "minus" });
            for (int i = 1; i <= 24; i++) k["f" + i] = (ushort)(0x6F + i);
            for (int i = 0; i <= 9; i++) k["kp_" + i] = (ushort)(0x60 + i);
            return k;
        }

        static Native.INPUT KeyInput(ushort vk, bool up)
        {
            var i = new Native.INPUT { type = Native.INPUT_KEYBOARD };
            uint flags = up ? Native.KEYEVENTF_KEYUP : 0;
            if (Extended.Contains(vk)) flags |= Native.KEYEVENTF_EXTENDEDKEY;
            i.U.ki = new Native.KEYBDINPUT { wVk = vk, wScan = (ushort)Native.MapVirtualKeyW(vk, 0), dwFlags = flags };
            return i;
        }

        static Native.INPUT UnicodeInput(char ch, bool up)
        {
            var i = new Native.INPUT { type = Native.INPUT_KEYBOARD };
            i.U.ki = new Native.KEYBDINPUT { wVk = 0, wScan = ch, dwFlags = Native.KEYEVENTF_UNICODE | (up ? Native.KEYEVENTF_KEYUP : 0) };
            return i;
        }

        // "ctrl+shift+t" -> virtual keys; a single printable character is looked up on the current layout.
        static List<ushort> ParseCombo(string combo)
        {
            var list = new List<ushort>();
            if (combo == "+") { list.Add(ForChar('+')); return list; }
            foreach (var raw in combo.Split('+'))
            {
                var part = raw.Trim();
                if (part.Length == 0) continue;
                ushort vk;
                if (Keys.TryGetValue(part, out vk)) list.Add(vk);
                else if (part.Length == 1) list.Add(ForChar(part[0]));
                else throw new Exception("unknown key: " + part);
            }
            if (list.Count == 0) throw new Exception("no key given");
            return list;
        }

        static ushort ForChar(char ch)
        {
            if (ch >= 'a' && ch <= 'z') return (ushort)(ch - 'a' + 0x41);
            if (ch >= 'A' && ch <= 'Z') return (ushort)(ch - 'A' + 0x41);
            if (ch >= '0' && ch <= '9') return (ushort)ch;
            short scan = Native.VkKeyScanW(ch);
            if (scan == -1) throw new Exception("no key for '" + ch + "' on this keyboard layout");
            return (ushort)(scan & 0xFF);
        }

        static void KeysDown(string combo)
        {
            var keys = ParseCombo(combo);
            WithEscFree(keys, () => { foreach (var vk in keys) Send(KeyInput(vk, false)); });
        }
        static void KeysUp(string combo)
        {
            var keys = ParseCombo(combo);
            keys.Reverse();
            WithEscFree(keys, () => { foreach (var vk in keys) Send(KeyInput(vk, true)); });
        }

        static void KeyCombo(string combo, int repeat, int holdMs)
        {
            var keys = ParseCombo(combo);
            WithEscFree(keys, () =>
            {
                for (int n = 0; n < repeat; n++)
                {
                    ThrowIfStopped();
                    var down = new List<Native.INPUT>();
                    foreach (var vk in keys) down.Add(KeyInput(vk, false));
                    Send(down.ToArray());
                    try { if (holdMs > 0) PauseUnlessStopped(Math.Min(holdMs, 10000)); }
                    finally
                    {
                        // Held keys always go up again, also when Esc cut the hold short.
                        var up = new List<Native.INPUT>();
                        for (int i = keys.Count - 1; i >= 0; i--) up.Add(KeyInput(keys[i], true));
                        Send(up.ToArray());
                    }
                    ThrowIfStopped();
                    if (n + 1 < repeat) Thread.Sleep(8);
                }
            });
        }

        // One character per SendInput with a short pause: WinUI apps (the Windows 11 Notepad, for one) drop or
        // garble characters that arrive as one burst; 3 ms was enough in tests, 4 ms leaves a margin.
        const int TypePauseMs = 4;

        static void TypeText(string text, int delayMs)
        {
            int pause = delayMs > 0 ? delayMs : TypePauseMs;
            for (int i = 0; i < text.Length; i++)
            {
                ThrowIfStopped();
                char ch = text[i];
                if (ch == '\r') continue;
                if (ch == '\n' || ch == '\t')
                {
                    // Line breaks and tabs as real keys: editors treat a Unicode CR differently.
                    ushort vk = ch == '\n' ? (ushort)0x0D : (ushort)0x09;
                    Send(KeyInput(vk, false), KeyInput(vk, true));
                }
                else if (char.IsHighSurrogate(ch) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
                {
                    // Both halves of an emoji in one go.
                    char low = text[++i];
                    Send(UnicodeInput(ch, false), UnicodeInput(low, false), UnicodeInput(ch, true), UnicodeInput(low, true));
                }
                else Send(UnicodeInput(ch, false), UnicodeInput(ch, true));
                Thread.Sleep(pause);
            }
        }

        // ---- windows ----

        static string ExePath(int pid)
        {
            IntPtr h = Native.OpenProcess(Native.PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)pid);
            if (h == IntPtr.Zero) return null;
            try
            {
                var sb = new StringBuilder(1024);
                int size = sb.Capacity;
                return Native.QueryFullProcessImageName(h, 0, sb, ref size) ? sb.ToString() : null;
            }
            finally { Native.CloseHandle(h); }
        }

        static bool IsElevated(int pid) { return Says(pid, 20 /* TokenElevation */); }

        /// What Windows says about the rights of a program; also true when it does not let this one ask.
        static bool Says(int pid, int what)
        {
            IntPtr h = Native.OpenProcess(Native.PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)pid);
            if (h == IntPtr.Zero) return true; // not even allowed to look: treat as protected
            try
            {
                IntPtr token;
                if (!Native.OpenProcessToken(h, 0x0008, out token)) return true;
                try
                {
                    int yes, len;
                    return Native.GetTokenInformation(token, what, out yes, 4, out len) && yes != 0;
                }
                finally { Native.CloseHandle(token); }
            }
            finally { Native.CloseHandle(h); }
        }

        static string Text(IntPtr hwnd)
        {
            var sb = new StringBuilder(512);
            Native.GetWindowText(hwnd, sb, sb.Capacity);
            return sb.ToString();
        }
        static string ClassOf(IntPtr hwnd)
        {
            var sb = new StringBuilder(256);
            Native.GetClassName(hwnd, sb, sb.Capacity);
            return sb.ToString();
        }

        static bool Cloaked(IntPtr hwnd)
        {
            int value;
            return Native.DwmGetWindowAttribute(hwnd, Native.DWMWA_CLOAKED, out value, 4) == 0 && value != 0;
        }

        // A Store app's frame belongs to ApplicationFrameHost.exe; the app is the process of its child window.
        static int AppPid(IntPtr hwnd, int pid, string exe)
        {
            if (exe == null || !exe.Equals("ApplicationFrameHost.exe", StringComparison.OrdinalIgnoreCase)) return pid;
            int found = pid;
            Native.EnumChildWindows(hwnd, (child, l) =>
            {
                uint cpid;
                Native.GetWindowThreadProcessId(child, out cpid);
                if ((int)cpid != pid) { found = (int)cpid; return false; }
                return true;
            }, IntPtr.Zero);
            return found;
        }

        // Where a window is, without its invisible borders.
        static Rectangle FrameOf(IntPtr hwnd)
        {
            Native.RECT rect;
            if (Native.DwmGetWindowAttribute(hwnd, Native.DWMWA_EXTENDED_FRAME_BOUNDS, out rect, Marshal.SizeOf(typeof(Native.RECT))) != 0) Native.GetWindowRect(hwnd, out rect);
            return Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
        }

        static WindowInfo Info(IntPtr hwnd, int z)
        {
            if (hwnd == IntPtr.Zero) return null;
            uint pid;
            Native.GetWindowThreadProcessId(hwnd, out pid);
            string path = ExePath((int)pid);
            string exe = path != null ? Path.GetFileName(path) : null;
            int appPid = AppPid(hwnd, (int)pid, exe);
            if (appPid != (int)pid)
            {
                var appPath = ExePath(appPid);
                if (appPath != null) { path = appPath; exe = Path.GetFileName(appPath); }
            }
            var frame = FrameOf(hwnd);
            return new WindowInfo
            {
                hwnd = hwnd.ToInt64(), pid = appPid, exe = exe, path = path, title = Text(hwnd), cls = ClassOf(hwnd),
                x = frame.X, y = frame.Y, w = frame.Width, h = frame.Height,
                minimized = Native.IsIconic(hwnd), maximized = Native.IsZoomed(hwnd), z = z,
            };
        }

        static Dictionary<string, object> Describe(IntPtr hwnd, int z)
        {
            var i = Info(hwnd, z);
            if (i == null) return null;
            return Obj("hwnd", i.hwnd, "pid", i.pid, "exe", i.exe, "path", i.path, "title", i.title, "class", i.cls,
                "x", i.x, "y", i.y, "w", i.w, "h", i.h, "minimized", i.minimized, "maximized", i.maximized, "z", i.z,
                "elevated", !selfElevated && IsElevated(i.pid), "description", Description(i.path));
        }

        static readonly Dictionary<string, string> DescriptionCache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        static string Description(string path)
        {
            if (path == null) return null;
            string d;
            if (DescriptionCache.TryGetValue(path, out d)) return d;
            try
            {
                var v = FileVersionInfo.GetVersionInfo(path);
                d = !string.IsNullOrEmpty(v.FileDescription) ? v.FileDescription : v.ProductName;
            }
            catch { d = null; }
            DescriptionCache[path] = d;
            return d;
        }

        // Top-level windows a person can see or switch to, front to back.
        static List<object> ListWindows(bool all)
        {
            var list = new List<object>();
            int z = 0;
            Native.EnumWindows((hwnd, l) =>
            {
                z++;
                if (!Native.IsWindowVisible(hwnd)) return true;
                int ex = Native.GetWindowLong(hwnd, Native.GWL_EXSTYLE);
                if (!all)
                {
                    if ((ex & Native.WS_EX_TOOLWINDOW) != 0) return true;
                    // An owned window goes along with its owner, unless the owner is not on screen (a dialog of a
                    // hidden program, like Windows' own "Performance Options"): then it counts by itself.
                    var owner = Native.GetWindow(hwnd, Native.GW_OWNER);
                    if (owner != IntPtr.Zero && Native.IsWindowVisible(owner) && !Native.IsIconic(owner)) return true;
                    if (Cloaked(hwnd)) return true;
                    if (Text(hwnd).Length == 0) return true;
                }
                var d = Describe(hwnd, z);
                if (d != null) list.Add(d);
                return true;
            }, IntPtr.Zero);
            return list;
        }

        static IntPtr RootAt(int x, int y)
        {
            var h = Native.WindowFromPoint(new Native.POINT { X = x, Y = y });
            if (h == IntPtr.Zero) return h;
            var root = Native.GetAncestor(h, Native.GA_ROOT);
            return root != IntPtr.Zero ? root : h;
        }

        /// Changes how a window is shown. With the first window a program shows, Windows does what the program itself was
        /// started with instead; the engine is started without a window, so its first call would make the window vanish.
        static void Show(IntPtr hwnd, int how)
        {
            Native.ShowWindow(hwnd, how);
            if (!Native.IsWindowVisible(hwnd)) Native.ShowWindow(hwnd, how);
        }

        static List<object> HideWindows(List<long> hwnds)
        {
            var done = new List<object>();
            foreach (var value in hwnds)
            {
                var hwnd = new IntPtr(value);
                if (!Native.IsWindow(hwnd) || Hidden.ContainsKey(value)) continue;
                var wp = new Native.WINDOWPLACEMENT { length = Marshal.SizeOf(typeof(Native.WINDOWPLACEMENT)) };
                if (!Native.GetWindowPlacement(hwnd, ref wp)) continue;
                if (Native.IsIconic(hwnd)) continue; // already out of the way; leave it as it is
                Hidden[value] = wp;
                Show(hwnd, Native.SW_SHOWMINNOACTIVE);
                done.Add(value);
            }
            return done;
        }

        // Windows Void Code opened or brought up go back down when it hands the screen back. Unlike HideWindows,
        // nothing is remembered: they are not brought back later.
        static List<object> MinimizeWindows(List<long> hwnds)
        {
            var done = new List<object>();
            foreach (var value in hwnds)
            {
                var hwnd = new IntPtr(value);
                if (!Native.IsWindow(hwnd) || Native.IsIconic(hwnd) || Hidden.ContainsKey(value)) continue;
                Show(hwnd, Native.SW_SHOWMINNOACTIVE);
                done.Add(value);
            }
            return done;
        }

        static List<object> RestoreWindows(List<long> hwnds)
        {
            var done = new List<object>();
            // Restore in reverse z-order so the stacking stays roughly as it was.
            for (int i = hwnds.Count - 1; i >= 0; i--)
            {
                long value = hwnds[i];
                var hwnd = new IntPtr(value);
                Native.WINDOWPLACEMENT wp;
                bool known = Hidden.TryGetValue(value, out wp);
                Hidden.Remove(value);
                if (!Native.IsWindow(hwnd) || !Native.IsIconic(hwnd)) continue;
                if (known)
                {
                    // Back to how it was (normal or maximised) without taking the focus.
                    wp.showCmd = wp.showCmd == 3 ? 3 : Native.SW_SHOWNOACTIVATE;
                    wp.flags = 0;
                    Native.SetWindowPlacement(hwnd, ref wp);
                    if (!Native.IsWindowVisible(hwnd)) Show(hwnd, wp.showCmd);
                }
                else Show(hwnd, Native.SW_SHOWNOACTIVATE);
                done.Add(value);
            }
            return done;
        }

        static bool Activate(IntPtr hwnd)
        {
            if (!Native.IsWindow(hwnd)) return false;
            if (Native.IsIconic(hwnd)) Show(hwnd, Native.SW_RESTORE);
            var fg = Native.GetForegroundWindow();
            uint fgPid;
            uint fgThread = Native.GetWindowThreadProcessId(fg, out fgPid);
            uint me = Native.GetCurrentThreadId();
            // Windows only lets the process with the last input change the foreground; borrow its input state.
            bool attached = fgThread != 0 && fgThread != me && Native.AttachThreadInput(me, fgThread, true);
            try
            {
                Native.BringWindowToTop(hwnd);
                if (!Native.IsWindowVisible(hwnd)) Show(hwnd, Native.SW_SHOW);
                if (!Native.SetForegroundWindow(hwnd))
                {
                    // A lone Alt press makes this process "the one with input", which unlocks SetForegroundWindow.
                    Send(KeyInput(0x12, false), KeyInput(0x12, true));
                    Native.SetForegroundWindow(hwnd);
                }
            }
            finally { if (attached) Native.AttachThreadInput(me, fgThread, false); }
            Thread.Sleep(60);
            return Native.GetForegroundWindow() == hwnd;
        }

        static int Launch(string target, string args)
        {
            if (target.Length == 0) throw new Exception("nothing to start");
            var psi = new ProcessStartInfo(target, args) { UseShellExecute = true };
            var p = Process.Start(psi);
            try { return p != null ? p.Id : 0; } catch { return 0; }
        }

        // Start menu entries: name and what to start (a shortcut, or shell:AppsFolder\<id> for Store apps).
        static List<object> StartMenuApps()
        {
            var list = new List<object>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                var shellType = Type.GetTypeFromProgID("Shell.Application");
                dynamic shell = Activator.CreateInstance(shellType);
                dynamic folder = shell.NameSpace("shell:AppsFolder");
                foreach (dynamic item in folder.Items())
                {
                    string name = item.Name;
                    string id = item.Path;
                    if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(id) || !seen.Add(name)) continue;
                    list.Add(Obj("name", name, "id", id, "launch", "shell:AppsFolder\\" + id, "exe", ExeForAppId(id)));
                }
                Marshal.ReleaseComObject(shell);
            }
            catch (Exception e) { list.Add(Obj("error", e.Message)); }
            return list;
        }

        // An app's icon as PNG (base64): target is a file path or "shell:AppsFolder\<app id>". Null when there is none.
        static string IconPng(string target, int size)
        {
            if (string.IsNullOrEmpty(target)) return null;
            Native.IShellItemImageFactory factory;
            try { Native.SHCreateItemFromParsingName(target, IntPtr.Zero, typeof(Native.IShellItemImageFactory).GUID, out factory); }
            catch { return null; }
            IntPtr hbm = IntPtr.Zero;
            try
            {
                var want = new Native.SIZE { cx = size, cy = size };
                if (factory.GetImage(want, Native.SIIGBF_ICONONLY, out hbm) != 0 || hbm == IntPtr.Zero) return null;
                Native.BITMAP bm;
                if (Native.GetObject(hbm, Marshal.SizeOf(typeof(Native.BITMAP)), out bm) == 0) return null;
                using (var copy = new Bitmap(bm.bmWidth, bm.bmHeight, PixelFormat.Format32bppArgb))
                {
                    if (bm.bmBitsPixel == 32 && bm.bmBits != IntPtr.Zero)
                    {
                        // The shell hands out a bottom-up DIB with straight alpha; copy it row by row, flipped.
                        var data = copy.LockBits(new Rectangle(0, 0, bm.bmWidth, bm.bmHeight), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
                        var row = new byte[bm.bmWidthBytes];
                        for (int y = 0; y < bm.bmHeight; y++)
                        {
                            Marshal.Copy(new IntPtr(bm.bmBits.ToInt64() + (long)(bm.bmHeight - 1 - y) * bm.bmWidthBytes), row, 0, bm.bmWidthBytes);
                            Marshal.Copy(row, 0, new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride), Math.Min(row.Length, data.Stride));
                        }
                        copy.UnlockBits(data);
                    }
                    else
                    {
                        using (var plain = Image.FromHbitmap(hbm)) using (var g = Graphics.FromImage(copy)) g.DrawImage(plain, 0, 0);
                    }
                    using (var ms = new MemoryStream())
                    {
                        copy.Save(ms, ImageFormat.Png);
                        return Convert.ToBase64String(ms.ToArray());
                    }
                }
            }
            finally
            {
                if (hbm != IntPtr.Zero) Native.DeleteObject(hbm);
                Marshal.ReleaseComObject(factory);
            }
        }

        // Classic apps in AppsFolder are "{known folder}\\dir\\app.exe" or a full path; Store apps have no exe here.
        static string ExeForAppId(string id)
        {
            if (id.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) return Path.GetFileName(id);
            return null;
        }

        // ---- which Void Code thread started a process ----
        // Antigravity starts the MCP server of a thread without the thread's variables, but its own process has them
        // (Void Code starts it with T3CODE_THREAD_ID). Walks up from pid and reads one variable from each process's
        // environment block. Only processes of the same user can be read; nothing is changed.

        static Dictionary<string, object> AncestorEnv(int pid, string name, int depth)
        {
            if (pid <= 4 || name.Length == 0 || name.IndexOf('=') >= 0) return Obj("value", null, "pid", 0);
            long childCreated = long.MaxValue;
            for (int i = 0; i < depth && pid > 4; i++)
            {
                IntPtr h = Native.OpenProcess(0x0410, false, (uint)pid); // PROCESS_QUERY_INFORMATION | PROCESS_VM_READ
                if (h == IntPtr.Zero) break;
                try
                {
                    long created, exited, kernel, user;
                    // A parent id can be reused by a newer process after the parent ended: that one is no ancestor.
                    if (!Native.GetProcessTimes(h, out created, out exited, out kernel, out user) || created > childCreated) break;
                    childCreated = created;
                    var pbi = new Native.PROCESS_BASIC_INFORMATION();
                    int ret;
                    if (Native.NtQueryInformationProcess(h, 0, ref pbi, Marshal.SizeOf(pbi), out ret) != 0) break;
                    string value = EnvironmentValue(h, pbi.PebBaseAddress, name);
                    if (value != null) return Obj("value", value, "pid", pid);
                    pid = (int)pbi.InheritedFromUniqueProcessId.ToInt64();
                }
                finally { Native.CloseHandle(h); }
            }
            return Obj("value", null, "pid", 0);
        }

        static IntPtr ReadPointer(IntPtr h, IntPtr address)
        {
            var buffer = new byte[IntPtr.Size];
            IntPtr read;
            if (!Native.ReadProcessMemory(h, address, buffer, new IntPtr(buffer.Length), out read) || read.ToInt64() != buffer.Length) return IntPtr.Zero;
            return IntPtr.Size == 8 ? new IntPtr(BitConverter.ToInt64(buffer, 0)) : new IntPtr(BitConverter.ToInt32(buffer, 0));
        }

        static string EnvironmentValue(IntPtr h, IntPtr peb, string name)
        {
            if (peb == IntPtr.Zero) return null;
            bool wow64Self, wow64Other;
            // A 32-bit process seen from a 64-bit engine has another layout; such a parent is skipped.
            if (Native.IsWow64Process(Native.GetCurrentProcess(), out wow64Self) && Native.IsWow64Process(h, out wow64Other) && wow64Self != wow64Other) return null;
            bool x64 = IntPtr.Size == 8;
            IntPtr parameters = ReadPointer(h, new IntPtr(peb.ToInt64() + (x64 ? 0x20 : 0x10)));
            if (parameters == IntPtr.Zero) return null;
            IntPtr block = ReadPointer(h, new IntPtr(parameters.ToInt64() + (x64 ? 0x80 : 0x48)));
            IntPtr sizeField = ReadPointer(h, new IntPtr(parameters.ToInt64() + (x64 ? 0x3F0 : 0x290)));
            if (block == IntPtr.Zero) return null;
            long size = sizeField.ToInt64();
            if (size <= 0 || size > 1 << 20) size = 64 * 1024;
            var bytes = new byte[size];
            IntPtr got;
            if (!Native.ReadProcessMemory(h, block, bytes, new IntPtr(size), out got) || got.ToInt64() <= 0) return null;
            string text = Encoding.Unicode.GetString(bytes, 0, (int)(got.ToInt64() & ~1L));
            string prefix = name + "=";
            foreach (var entry in text.Split('\0'))
            {
                if (entry.Length == 0) break;
                if (entry.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return entry.Substring(prefix.Length);
            }
            return null;
        }

        // ---- clipboard (needs an STA thread) ----

        static T OnSta<T>(Func<T> work)
        {
            T result = default(T);
            Exception error = null;
            var t = new Thread(() => { try { result = work(); } catch (Exception e) { error = e; } });
            t.SetApartmentState(ApartmentState.STA);
            t.Start();
            t.Join(5000);
            if (error != null) throw error;
            return result;
        }

        static string ClipboardGet() { return OnSta(() => Clipboard.ContainsText() ? Clipboard.GetText() : ""); }
        static void ClipboardSet(string text)
        {
            OnSta(() =>
            {
                if (text.Length == 0) Clipboard.Clear(); else Clipboard.SetText(text);
                return true;
            });
        }
    }
}
