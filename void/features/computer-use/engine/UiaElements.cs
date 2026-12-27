// Void Code computer use: asking Windows (UI Automation) for the buttons and fields of windows, and the engine's
// commands `elements` and `locate`. The rules are in Elements.cs.
//
// Every question asks for all properties at once (one CacheRequest), never one by one, and runs on a thread of its own
// with a time limit. Nothing here changes an app: clicks are made with the real mouse, never through UI Automation.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

namespace VoidCode.ComputerUse
{
    class UiaSource : IElementSource
    {
        static readonly object Gate = new object();
        static CacheRequest basics;
        static readonly Condition InSight = new PropertyCondition(AutomationElement.IsOffscreenProperty, false);

        readonly Func<Point, IntPtr> rootAt;
        long asking;

        public UiaSource(Func<Point, IntPtr> rootAt) { this.rootAt = rootAt; }

        /// The window that is being asked right now, for when its app does not answer.
        public long Asking { get { return Interlocked.Read(ref asking); } }
        void Ask(long window) { Interlocked.Exchange(ref asking, window); }

        public Rectangle Screen { get { return System.Windows.Forms.SystemInformation.VirtualScreen; } }

        /// Loads what UI Automation needs. A second thread has to wait here: while its parts for classic windows are being
        /// loaded, it would silently go on without them.
        public static void Ready()
        {
            lock (Gate)
            {
                if (basics != null) return;
                ClientSettings.RegisterClientSideProviders(new ClientSideProviderDescription[0]); // loads the default ones first
                var request = new CacheRequest();
                foreach (var property in new[]
                {
                    AutomationElement.ControlTypeProperty, AutomationElement.NameProperty, AutomationElement.BoundingRectangleProperty,
                    AutomationElement.IsOffscreenProperty, AutomationElement.IsEnabledProperty, AutomationElement.HasKeyboardFocusProperty,
                    AutomationElement.IsPasswordProperty, AutomationElement.NativeWindowHandleProperty, AutomationElement.IsInvokePatternAvailableProperty,
                    TogglePattern.ToggleStateProperty, SelectionItemPattern.IsSelectedProperty, ExpandCollapsePattern.ExpandCollapseStateProperty,
                }) request.Add(property);
                basics = request;
            }
        }

        // An element can be gone at any moment, and some apps answer with errors: then there is nothing there.
        static T Try<T>(Func<T> ask) where T : class
        {
            try { return ask(); }
            catch (Exception) { return null; }
        }

        static T Get<T>(AutomationElement e, AutomationProperty property, T otherwise)
        {
            try
            {
                var value = e.GetCachedPropertyValue(property, true);
                return value is T ? (T)value : otherwise;
            }
            catch (Exception) { return otherwise; }
        }

        static ElementInfo Read(AutomationElement e)
        {
            if (e == null) return null;
            var type = Get<ControlType>(e, AutomationElement.ControlTypeProperty, null);
            var info = new ElementInfo
            {
                Handle = e,
                Role = Roles.Of(type != null ? type.Id : 0),
                Name = Labels.Clean(Get(e, AutomationElement.NameProperty, "")),
                Offscreen = Get(e, AutomationElement.IsOffscreenProperty, false),
                Enabled = Get(e, AutomationElement.IsEnabledProperty, true),
                Focused = Get(e, AutomationElement.HasKeyboardFocusProperty, false),
                Password = Get(e, AutomationElement.IsPasswordProperty, false),
                Clickable = Get(e, AutomationElement.IsInvokePatternAvailableProperty, false),
            };
            var id = Try(() => e.GetRuntimeId());
            if (id != null && id.Length > 0) info.Id = string.Join(".", id);
            var frame = Get(e, AutomationElement.BoundingRectangleProperty, System.Windows.Rect.Empty);
            if (!frame.IsEmpty && Math.Abs(frame.X) < 1e6 && Math.Abs(frame.Y) < 1e6 && frame.Width < 1e6 && frame.Height < 1e6)
                info.Frame = Rectangle.FromLTRB((int)Math.Round(frame.Left), (int)Math.Round(frame.Top), (int)Math.Round(frame.Right), (int)Math.Round(frame.Bottom));
            var hwnd = new IntPtr(Get(e, AutomationElement.NativeWindowHandleProperty, 0));
            info.Own = hwnd.ToInt64();
            if (hwnd != IntPtr.Zero && hwnd != GetDesktopWindow()) info.Window = Native.GetAncestor(hwnd, Native.GA_ROOT).ToInt64();

            var state = new List<string>();
            var toggle = Get(e, TogglePattern.ToggleStateProperty, ToggleState.Off);
            if (toggle != ToggleState.Off) state.Add(toggle == ToggleState.On ? "checked" : "mixed");
            if (Get(e, SelectionItemPattern.IsSelectedProperty, false)) state.Add("selected");
            var open = Get(e, ExpandCollapsePattern.ExpandCollapseStateProperty, ExpandCollapseState.LeafNode);
            if (open != ExpandCollapseState.LeafNode) state.Add(open == ExpandCollapseState.Collapsed ? "collapsed" : "expanded");
            info.State = string.Join(" ", state);
            return info;
        }

        /// The element of a whole window, null when it says nothing.
        public ElementInfo Window(long hwnd)
        {
            Ask(hwnd);
            var info = Try(() => { using (basics.Activate()) return Read(AutomationElement.FromHandle(new IntPtr(hwnd))); });
            if (info == null) return null;
            info.Window = hwnd;
            info.WindowEnabled = IsWindowEnabled(new IntPtr(hwnd));
            return info;
        }

        public List<ElementInfo> Children(ElementInfo parent, bool visibleOnly)
        {
            Ask(parent.Window);
            var element = (AutomationElement)parent.Handle;
            if (visibleOnly)
            {
                var rows = TreeWalker.ControlViewWalker;
                return Rows.Seen(parent.Frame,
                    () => Try(() => Read(rows.GetFirstChild(element, basics))),
                    row => Try(() => Read(rows.GetNextSibling((AutomationElement)row.Handle, basics))),
                    () => All(element, InSight));
            }
            return All(element, Condition.TrueCondition);
        }

        static List<ElementInfo> All(AutomationElement element, Condition condition)
        {
            var list = new List<ElementInfo>();
            var found = Try(() => { using (basics.Activate()) return element.FindAll(TreeScope.Children, condition); });
            if (found != null) foreach (AutomationElement e in found) list.Add(Read(e));
            return list;
        }

        public ElementInfo Refresh(ElementInfo old)
        {
            Ask(old.Window);
            var hwnd = new IntPtr(old.Window);
            if (old.Window != 0 && (!Native.IsWindow(hwnd) || !Native.IsWindowVisible(hwnd))) return null;
            // Some apps go on describing a button that is gone.
            if (old.Own != 0 && !Native.IsWindow(new IntPtr(old.Own))) return null;
            var now = Try(() => Read(((AutomationElement)old.Handle).GetUpdatedCache(basics)));
            if (now == null) return null;
            now.Window = old.Window;
            now.WindowEnabled = old.Window == 0 || IsWindowEnabled(hwnd);
            if (Native.IsIconic(hwnd)) now.Offscreen = true;
            // Moved: the list it scrolls in may have moved as well, so its old place says nothing anymore.
            if (now.Frame == old.Frame) now.Clip = old.Clip;
            return now;
        }

        public ElementInfo At(Point point)
        {
            Ask(WindowAt(point));
            return Try(() => { using (basics.Activate()) return Read(AutomationElement.FromPoint(new System.Windows.Point(point.X, point.Y))); });
        }

        /// Its own description of what is there, name by name: never a value.
        public ElementInfo Older(Point point)
        {
            Ask(WindowAt(point));
            return Try(() =>
            {
                Accessibility.IAccessible there;
                object child;
                if (AccessibleObjectFromPoint(new Native.POINT { X = point.X, Y = point.Y }, out there, out child) != 0 || there == null) return null;
                int x, y, w, h;
                there.accLocation(out x, out y, out w, out h, child);
                var role = there.get_accRole(child);
                return new ElementInfo { Role = role is int ? Roles.OfOlder((int)role) : "custom", Name = Labels.Clean(there.get_accName(child)), Frame = new Rectangle(x, y, w, h) };
            });
        }

        public ElementInfo Focused()
        {
            Ask(Native.GetForegroundWindow().ToInt64());
            var info = Try(() => { using (basics.Activate()) return Read(AutomationElement.FocusedElement); });
            for (var e = info; e != null && info.Window == 0; e = Parent(e)) info.Window = e.Window;
            return info;
        }

        public ElementInfo Parent(ElementInfo element)
        {
            return Try(() => Read(TreeWalker.RawViewWalker.GetParent((AutomationElement)element.Handle, basics)));
        }

        public long WindowAt(Point point) { return rootAt(point).ToInt64(); }

        /// The first characters of what is in a field, null when it does not say or is a password.
        public string Value(ElementInfo e, int most)
        {
            if (e.Password) return null;
            Ask(e.Window);
            var element = (AutomationElement)e.Handle;
            object pattern;
            var text = Try(() => element.TryGetCurrentPattern(TextPattern.Pattern, out pattern) ? ((TextPattern)pattern).DocumentRange.GetText(most) : null)
                ?? Try(() => element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) ? ((ValuePattern)pattern).Current.Value : null);
            return text != null && text.Length > most ? text.Substring(0, most) : text;
        }

        [DllImport("oleacc.dll")]
        static extern int AccessibleObjectFromPoint(Native.POINT point, [MarshalAs(UnmanagedType.Interface)] out Accessibility.IAccessible there, [MarshalAs(UnmanagedType.Struct)] out object child);
        [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
        [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
        public static bool Enabled(long hwnd) { return IsWindowEnabled(new IntPtr(hwnd)); }
    }

    /// Whether a thread does something right now. Windows is asked about that one thread: its list of all of them takes
    /// milliseconds, enough for an app to begin with a dialog before the answer is there.
    static class Busy
    {
        [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int what, IntPtr buffer, int size, out int needed);
        [DllImport("ntdll.dll")] static extern int NtQueryInformationThread(IntPtr thread, int what, IntPtr buffer, int size, out int needed);
        [DllImport("kernel32.dll")] static extern IntPtr OpenThread(uint access, bool inherit, uint thread);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
        const int OneSize = 0x50;
        static readonly IntPtr one = Marshal.AllocHGlobal(OneSize);
        static IntPtr buffer = IntPtr.Zero;
        static int size = 1 << 20;

        /// False also when it cannot be told.
        public static bool Now(uint thread)
        {
            if (IntPtr.Size != 8) return false; // the places below are those of a 64-bit Windows
            return Alone(thread) ?? Listed(thread);
        }

        /// Null when Windows does not say.
        public static bool? Alone(uint thread)
        {
            IntPtr handle = OpenThread(0x0800 /* THREAD_QUERY_LIMITED_INFORMATION */, false, thread);
            if (handle == IntPtr.Zero) return null;
            int needed;
            try { return NtQueryInformationThread(handle, 40 /* ThreadSystemThreadInformation */, one, OneSize, out needed) == 0 && Marshal.ReadInt64(one, 0x30) == thread ? Works(one) : (bool?)null; }
            finally { CloseHandle(handle); }
        }

        // 5: it waits, 13: for messages.
        static bool Works(IntPtr thread) { return !(Marshal.ReadInt32(thread, 0x44) == 5 && Marshal.ReadInt32(thread, 0x48) == 13); }

        public static bool Listed(uint thread)
        {
            if (buffer == IntPtr.Zero) buffer = Marshal.AllocHGlobal(size);
            int needed, status;
            while ((status = NtQuerySystemInformation(5 /* processes and their threads */, buffer, size, out needed)) == unchecked((int)0xC0000004) /* too small */ && size < 1 << 26)
            {
                Marshal.FreeHGlobal(buffer);
                buffer = Marshal.AllocHGlobal(size = Math.Max(size * 2, needed + 65536));
            }
            if (status != 0) return false;
            for (long process = buffer.ToInt64(); ; )
            {
                int next = Marshal.ReadInt32(new IntPtr(process)), threads = Marshal.ReadInt32(new IntPtr(process + 4));
                for (int i = 0; i < threads; i++)
                {
                    long at = process + 0x100 + i * OneSize;
                    if (Marshal.ReadInt64(new IntPtr(at + 0x30)) != thread) continue;
                    return Works(new IntPtr(at));
                }
                if (next == 0) return false;
                process += next;
            }
        }
    }

    static partial class Program
    {
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint ms, out IntPtr result);

        // An app that hangs keeps the engine no longer than this, whatever it was asked.
        const int LookMs = 900;
        // One that needs longer than this to say that it is there is left out.
        const uint AnswerMs = 200;
        const int ValueLength = 500;
        static readonly ElementRefs Refs = new ElementRefs();

        // Looks whose app did not answer in time: their thread still waits. Nobody asks that app again until it does.
        class Look { public uint Thread; public volatile bool Over; }
        static readonly List<Look> Waiting = new List<Look>();
        static int warmed;

        /// Loads UI Automation in the background when a takeover starts, so that the first look is not a slow one.
        static void WarmElements()
        {
            if (Interlocked.Exchange(ref warmed, 1) != 0) return;
            new Thread(() => { try { LoadElements(); } catch (Exception) { } }) { IsBackground = true, Name = "elements-start" }.Start();
        }
        [MethodImpl(MethodImplOptions.NoInlining)]
        static void LoadElements() { UiaSource.Ready(); }

        static uint ThreadOf(long hwnd) { uint pid; return Native.GetWindowThreadProcessId(new IntPtr(hwnd), out pid); }

        static bool Answers(long hwnd)
        {
            uint thread = ThreadOf(hwnd);
            lock (Waiting)
            {
                Waiting.RemoveAll(look => look.Over);
                if (Waiting.Exists(look => look.Thread == thread)) return false;
            }
            return Listens(hwnd);
        }

        /// The app takes its messages: it is neither busy nor hanging.
        static bool Listens(long hwnd)
        {
            IntPtr result;
            return SendMessageTimeout(new IntPtr(hwnd), 0, IntPtr.Zero, IntPtr.Zero, 2 /* SMTO_ABORTIFHUNG */, AnswerMs, out result) != IntPtr.Zero;
        }

        /// Runs `work` aside; false when the app it was asking did not answer in time.
        static bool LookAside(UiaSource source, Action work)
        {
            var look = new Look();
            bool done = false;
            try
            {
                done = Aside.Run(() => { try { UiaSource.Ready(); work(); } finally { look.Over = true; } }, LookMs, ThrowIfStopped);
            }
            finally
            {
                if (!done && !look.Over)
                {
                    look.Thread = ThreadOf(source.Asking);
                    lock (Waiting) Waiting.Add(look);
                }
            }
            return done;
        }

        // Windows of Explorer's own that are always there: the taskbar and the desktop. They count only when they are named.
        static readonly HashSet<string> ShellWindows = new HashSet<string> { "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Progman", "WorkerW" };

        /// The windows that were named and with them those of the same programs, front to back: dialogs, menus and open lists
        /// are windows of their own, which `windows` does not name.
        static List<long> WithTheirDialogs(List<long> named)
        {
            var programs = new HashSet<int>();
            foreach (long value in named)
            {
                uint pid;
                Native.GetWindowThreadProcessId(new IntPtr(value), out pid);
                if (pid == 0) continue;
                // The frame of a Store app belongs to a program that has the frames of all of them.
                string path = ExePath((int)pid), exe = path != null ? Path.GetFileName(path) : null;
                int app = AppPid(new IntPtr(value), (int)pid, exe);
                if (app != (int)pid || !"ApplicationFrameHost.exe".Equals(exe, StringComparison.OrdinalIgnoreCase)) programs.Add(app);
            }
            var list = new List<long>();
            Native.EnumWindows((hwnd, l) =>
            {
                if (!Native.IsWindowVisible(hwnd) || Native.IsIconic(hwnd)) return true;
                long value = hwnd.ToInt64();
                if (!named.Contains(value))
                {
                    uint pid;
                    Native.GetWindowThreadProcessId(hwnd, out pid);
                    if (!programs.Contains((int)pid) && !named.Contains(Native.GetAncestor(hwnd, Native.GA_ROOTOWNER).ToInt64())) return true;
                    string cls = ClassOf(hwnd);
                    if (ShellWindows.Contains(cls) || cls == "tooltips_class32") return true;
                }
                var frame = FrameOf(hwnd);
                if (frame.Width > 3 && frame.Height > 3 && !Cloaked(hwnd)) list.Add(value);
                return true;
            }, IntPtr.Zero);
            return list;
        }

        static void ReadWindows(UiaSource source, TreeRead tree, List<long> hwnds, Stopwatch clock)
        {
            var windows = new List<ElementInfo>();
            var threads = new Dictionary<uint, bool>();
            foreach (long hwnd in hwnds)
            {
                bool answers;
                uint thread = ThreadOf(hwnd);
                if (!threads.TryGetValue(thread, out answers)) threads[thread] = answers = Answers(hwnd);
                var window = answers ? source.Window(hwnd) : null;
                if (window != null) windows.Add(window);
                else if (!answers) lock (tree) tree.Silent.Add(hwnd);
            }
            tree.Run(source, windows, () => clock.ElapsedMilliseconds);
        }

        static List<long> NamedWindows(Dictionary<string, object> r)
        {
            var named = Longs(r, "hwnds");
            if (named.Count == 0) throw new Exception("no windows given");
            return WithTheirDialogs(named);
        }

        static UiaSource NewSource() { return new UiaSource(point => RootAt(point.X, point.Y)); }

        static List<long> SilentIn(TreeRead tree, UiaSource source, bool done)
        {
            List<long> silent;
            lock (tree) silent = new List<long>(tree.Silent);
            if (!done && source.Asking != 0 && !silent.Contains(source.Asking)) silent.Add(source.Asking);
            return silent;
        }

        static Dictionary<string, object> Line(ElementInfo e)
        {
            if (e == null) return null;
            if (e.Handle != null) Refs.Remember(e);
            var state = new List<string>();
            if (!e.Enabled || !e.WindowEnabled) state.Add("disabled");
            if (e.Focused) state.Add("focused");
            if (e.Password) state.Add("password");
            if (e.State.Length > 0) state.Add(e.State);
            var place = e.Visible;
            return Obj("ref", e.Ref > 0 ? "e" + e.Ref : null, "role", e.Role, "name", e.Name, "x", place.X, "y", place.Y, "w", place.Width, "h", place.Height,
                "state", string.Join(" ", state), "hwnd", e.Window);
        }

        /// {hwnds, find, max, labels} -> what can be used in these windows and seen on the screen.
        static Dictionary<string, object> Elements(Dictionary<string, object> r)
        {
            ThrowIfStopped();
            var clock = Stopwatch.StartNew();
            var hwnds = NamedWindows(r);
            string find = Str(r, "find", "");
            int max = Math.Max(1, Math.Min(1000, Int(r, "max", 120)));
            var tree = new TreeRead();
            var source = NewSource();
            bool done = false;
            try { done = LookAside(source, () => ReadWindows(source, tree, hwnds, clock)); }
            finally { if (!done) tree.Close(); }

            var found = tree.Found(Bool(r, "labels"));
            if (Labels.Key(find).Length > 0) found = Labels.Containing(found, find);
            int all = found.Count;
            var locator = new Locator(source, null, null);
            found = found.FindAll(e => !locator.Covered(e));
            int covered = all - found.Count, total = found.Count;
            if (found.Count > max) found.RemoveRange(max, found.Count - max);
            var lines = new List<object>();
            foreach (var e in found) lines.Add(Line(e));
            return Obj("elements", lines, "total", total, "covered", covered, "complete", tree.Complete, "silent", SilentIn(tree, source, done),
                "ms", clock.ElapsedMilliseconds, "nodes", tree.Nodes, "calls", tree.Calls, "windows", hwnds.Count);
        }

        /// {ref} or {hwnds, name, role}: where to click it, or why not. {x, y} and {focused}: what is there. With `value` also
        /// what is in the field, never for passwords.
        static Dictionary<string, object> Locate(Dictionary<string, object> r)
        {
            ThrowIfStopped();
            var clock = Stopwatch.StartNew();
            string reference = Str(r, "ref", ""), name = Str(r, "name", "");
            bool place = r.ContainsKey("x"), focused = Bool(r, "focused");
            var tree = new TreeRead();
            var source = NewSource();
            var known = reference.Length > 0 ? Refs.Get(reference) : null;
            var hwnds = new List<long>();
            if (reference.Length == 0 && !place && !focused)
            {
                if (Labels.Key(name).Length == 0) throw new Exception("no element given");
                hwnds = NamedWindows(r);
            }
            Located located = null;
            string text = null;
            bool sawByPlace = false;
            Action work = () =>
            {
                var locator = new Locator(source, Thread.Sleep, window =>
                {
                    var one = new TreeRead();
                    ReadWindows(source, one, new List<long> { window }, clock);
                    return one;
                });
                Located answer;
                var point = new Point(Int(r, "x", 0), Int(r, "y", 0));
                long window0 = known != null ? known.Window : focused ? Native.GetForegroundWindow().ToInt64() : place ? source.WindowAt(point) : 0;
                if (window0 != 0 && !Answers(window0)) answer = new Located { Reason = "silent", Element = known };
                else if (focused || place)
                {
                    var there = focused ? source.Focused() : locator.Under(point);
                    answer = there != null ? new Located { Element = there } : new Located { Reason = "missing" };
                }
                else if (reference.Length > 0) answer = locator.Known(known);
                else
                {
                    ReadWindows(source, tree, hwnds, clock);
                    answer = locator.Named(tree, name, Str(r, "role", ""));
                }
                if (answer.Element != null && answer.Reason == null && Bool(r, "value")) text = source.Value(answer.Element, ValueLength);
                sawByPlace = locator.WentByPlace;
                located = answer;
            };
            bool done = false;
            try { done = LookAside(source, work); }
            finally { if (!done) tree.Close(); }
            // An answer that comes after the time was up may arrive while this one is written: it does not count.
            var result = done ? located : new Located { Reason = "silent", Element = known, Complete = false };
            string value = done ? text : null;
            bool byPlace = done && sawByPlace;

            var line = Line(result.Element) ?? Obj();
            line["found"] = result.Reason == null;
            if (result.Reason != null) line["reason"] = result.Reason;
            if (result.Found) { line["at"] = new[] { result.Point.X, result.Point.Y }; line["confirmed"] = result.Confirmed; }
            if (value != null) line["value"] = value;
            if (byPlace) line["byPlace"] = true;
            if (result.Candidates.Count > 0)
            {
                var candidates = new List<object>();
                foreach (var e in result.Candidates) candidates.Add(Line(e));
                line["candidates"] = candidates;
            }
            if (result.By != null) line["by"] = Obj("role", result.By.Role, "name", result.By.Name, "hwnd", result.By.Window);
            if (!result.Complete) line["complete"] = false;
            var silent = SilentIn(tree, source, done);
            if (silent.Count > 0) line["silent"] = silent;
            line["ms"] = clock.ElapsedMilliseconds;
            return line;
        }
    }
}
