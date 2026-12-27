// A window to test Computer Use against, on GitHub only (tools/computer-use-bench.mjs builds and starts it). It has what
// is hard to click: two buttons with one name, a dialog that opens late, a button that moves, a password field, a list
// of 1000 rows, menus, a part that takes seconds to describe itself, and it can freeze.
//
//   TestWindow.exe [--title <text>] [--at x,y] [--log <file>] [--legacy] [--row]     the window
//   TestWindow.exe --overlay                     a see-through window over the whole screen that lets every click through,
//                                                with the same window styles as Void Code's gold frame
//   TestWindow.exe --cover x,y,w,h               an ordinary window without a border at this place
//   TestWindow.exe --hand x,y,w,h                no window: a hand on the mouse, that moves it on and on within this place
//
// It tells what happens as one JSON object per line (on stdout and in the log): "ready" with the real places of its
// parts, "mouse" for every press of a button with the part that got it and "up" for its letting go, "click", "saved" and "done" for each command.
// The hand takes other commands: move on|off, clicks on|off, press, nudge <dx>,<dy>, where (see Hand). It tells "press" with
// the place it means and a number of its own, which Windows hands on to the window: "mouse" has it as "hand", or "engine" when
// Computer Use pressed. So every press is known again wherever and however late it arrives.
// Commands come as lines on stdin: wander on|off, slow on|off, work on|off (the window answers at once, but its thread
// never rests, as in a game), freeze <ms>, lag <ms> (that long the window does nothing after each Tab, before the keyboard
// moves), rename, rebuild, state, quit.
// --legacy describes itself to Windows the way programs before .NET Framework 4.7.1 do. --row adds a row with a button in
// it; it is not there otherwise, because Windows needs some 6 ms to ask each part of a window, and the list is timed.
//   csc /target:winexe /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll /out:TestWindow.exe TestWindow.cs
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8", FrameworkDisplayName = ".NET Framework 4.8")]

namespace VoidCode.ComputerUse.Test
{
    static class Told
    {
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
        static readonly object Gate = new object();
        /// Milliseconds on a clock that all programs share.
        public static double Now { get { return Math.Round(System.Diagnostics.Stopwatch.GetTimestamp() * 1000.0 / System.Diagnostics.Stopwatch.Frequency, 1); } }
        static readonly StreamWriter Out = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        public static string Log;

        public static void Tell(string what, params object[] more)
        {
            var message = new Dictionary<string, object> { { "event", what }, { "at", DateTime.UtcNow.ToString("o") } };
            for (int i = 0; i + 1 < more.Length; i += 2) message[(string)more[i]] = more[i + 1];
            string line = Json.Serialize(message);
            lock (Gate)
            {
                try { Out.WriteLine(line); } catch (IOException) { } // started from the Start menu, nobody listens
                if (Log != null) File.AppendAllText(Log, line + "\n");
            }
        }
    }

    /// Takes seconds to answer when Windows asks what it is, while the window itself still answers.
    class SlowPart : Panel
    {
        public volatile bool Slow;
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x3D /* WM_GETOBJECT */ && Slow) Thread.Sleep(3000);
            base.WndProc(ref m);
        }
    }

    /// Sees every press of a mouse button in this program, also those that miss.
    class Presses : IMessageFilter
    {
        public static volatile int Lag;
        [DllImport("user32.dll")] static extern int GetMessagePos();
        [DllImport("user32.dll")] static extern IntPtr GetMessageExtraInfo();

        static void Tell(string what, string button, ref Message m)
        {
            var part = Control.FromChildHandle(m.HWnd);
            long mark = GetMessageExtraInfo().ToInt64() & 0xFFFFFFFF;
            Told.Tell(what, "button", button, "part", part == null ? "?" : part.Name.Length > 0 ? part.Name : part.GetType().Name,
                "x", (int)(short)GetMessagePos(), "y", GetMessagePos() >> 16, "ms", Told.Now,
                "hand", mark >> 24 == Hand.Mark >> 24 ? (object)(mark & 0xFFFFFF) : null, "engine", mark >> 16 == 0x766F /* VoidComputer.cs, OwnMouse */);
        }

        public bool PreFilterMessage(ref Message m)
        {
            if (m.Msg == 0x100 /* WM_KEYDOWN */ && m.WParam.ToInt64() == 9 /* Tab */ && Lag > 0) Thread.Sleep(Lag);
            // Also the second press of a double click.
            if (m.Msg == 0x201 || m.Msg == 0xA1 /* on a title bar */ || m.Msg == 0x203) Tell("mouse", "left", ref m);
            else if (m.Msg == 0x204 || m.Msg == 0x206) Tell("mouse", "right", ref m);
            else if (m.Msg == 0x207 || m.Msg == 0x209) Tell("mouse", "middle", ref m);
            else if (m.Msg == 0x202) Tell("up", "left", ref m);
            else if (m.Msg == 0x205) Tell("up", "right", ref m);
            else if (m.Msg == 0x208) Tell("up", "middle", ref m);
            else if (m.Msg == 0x20A) Tell("wheel", "", ref m);
            return false;
        }
    }

    class EntryDialog : Form
    {
        readonly TextBox title = new TextBox { Name = "entry-title", AccessibleName = "Title", Bounds = new Rectangle(90, 20, 260, 24), TabIndex = 1 };
        readonly TextBox secret = new TextBox { Name = "entry-code", AccessibleName = "Code", Bounds = new Rectangle(90, 54, 260, 24), UseSystemPasswordChar = true, TabIndex = 3 };

        public EntryDialog()
        {
            Text = "New entry";
            Name = "entry";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterParent;
            ClientSize = new Size(370, 140);
            MinimizeBox = MaximizeBox = ShowInTaskbar = false;
            Controls.Add(new Label { Text = "Title:", Bounds = new Rectangle(16, 23, 70, 20), TabIndex = 0 });
            Controls.Add(title);
            Controls.Add(new Label { Text = "Code:", Bounds = new Rectangle(16, 57, 70, 20), TabIndex = 2 });
            Controls.Add(secret);
            var save = new Button { Name = "entry-save", Text = "Save", Bounds = new Rectangle(184, 98, 80, 28), TabIndex = 4 };
            save.Click += (s, e) => { Told.Tell("saved", "title", title.Text, "code", secret.Text.Length); Close(); };
            var cancel = new Button { Name = "entry-cancel", Text = "Cancel", Bounds = new Rectangle(270, 98, 80, 28), TabIndex = 5 };
            cancel.Click += (s, e) => { Told.Tell("click", "part", "entry-cancel"); Close(); };
            Controls.Add(save);
            Controls.Add(cancel);
            Shown += (s, e) => Told.Tell("dialog", "hwnd", Handle.ToInt64());
        }
    }

    class TestWindow : Form
    {
        const int DialogDelayMs = 700;
        Button save;
        readonly Button moving;
        readonly SlowPart slow;
        readonly Label last;
        bool working;
        readonly System.Windows.Forms.Timer wander = new System.Windows.Forms.Timer { Interval = 15 };

        public TestWindow(string title, Point at, bool withRow)
        {
            Text = title;
            Name = "window";
            StartPosition = FormStartPosition.Manual;
            Location = at;
            ClientSize = new Size(860, 560);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;

            var menu = new MenuStrip { Name = "menu" };
            var entry = new ToolStripMenuItem("Entry");
            var create = new ToolStripMenuItem("New entry...");
            create.Click += (s, e) => { Did("menu-new"); OpenLate(); };
            var quit = new ToolStripMenuItem("Quit");
            quit.Click += (s, e) => Close();
            entry.DropDownItems.Add(create);
            entry.DropDownItems.Add(new ToolStripMenuItem("Print", null, (s, e) => Did("menu-print")));
            entry.DropDownItems.Add(quit);
            menu.Items.Add(entry);
            menu.Items.Add(new ToolStripMenuItem("Help", null, (s, e) => Did("menu-help")));
            MainMenuStrip = menu;
            Controls.Add(menu);

            save = AddSave();
            Press("first-delete", "Delete", 130, 40);
            Press("second-delete", "Delete", 240, 40);
            Press("disabled", "Not now", 350, 40).Enabled = false;
            Press("under", "Under", 460, 40);
            Press("open", "Open late", 570, 40).Click += (s, e) => OpenLate();

            Field("Title:", "title", "Title", 90, false);
            Field("Password:", "password", "Password", 124, true).Text = "not to be read";
            var notes = Field("Notes:", "notes", "Notes", 158, false);
            notes.Multiline = true;
            notes.Height = 90;
            Controls.Add(new CheckBox { Name = "read-only", Text = "Read only", Bounds = new Rectangle(110, 262, 120, 24), Checked = true });
            var color = new ComboBox { Name = "color", AccessibleName = "Color", Bounds = new Rectangle(240, 262, 150, 24), DropDownStyle = ComboBoxStyle.DropDownList };
            color.Items.AddRange(new object[] { "Red", "Green", "Blue" });
            color.SelectedIndex = 0;
            color.SelectedIndexChanged += (s, e) => Told.Tell("click", "part", "color-" + color.SelectedItem);
            Controls.Add(color);

            var rows = new ListBox { Name = "rows", AccessibleName = "Rows", Bounds = new Rectangle(540, 90, 290, 330) };
            for (int i = 1; i <= 1000; i++) rows.Items.Add("Row " + i);
            rows.SelectedIndexChanged += (s, e) => Told.Tell("click", "part", "row-" + (rows.SelectedIndex + 1));
            Controls.Add(rows);

            moving = Press("moving", "Moving target", 20, 320);
            wander.Tick += (s, e) =>
            {
                // Back to the start instead of turning round: it must never be where it was a moment ago.
                moving.Left = moving.Right > 520 ? 20 : moving.Left + 4;
            };
            if (withRow) AddRow();

            slow = new SlowPart { Name = "slow", AccessibleName = "Slow part", Bounds = new Rectangle(20, 380, 200, 40), BorderStyle = BorderStyle.FixedSingle };
            Controls.Add(slow);
            last = new Label { Name = "last", Text = "Nothing pressed yet", Bounds = new Rectangle(20, 520, 500, 24) };
            Controls.Add(last);
        }

        /// A row with a button of its own where a click at the row would go, as in mail apps and lists of files.
        void AddRow()
        {
            var row = new Panel { Name = "row", AccessibleName = "Invoice 17", AccessibleRole = AccessibleRole.ListItem, Bounds = new Rectangle(240, 376, 280, 48), BorderStyle = BorderStyle.FixedSingle };
            row.Click += (s, e) => Did("row");
            var remove = new Button { Name = "row-remove", Text = "Remove", Bounds = new Rectangle(60, 6, 160, 34) };
            remove.Click += (s, e) => Did("row-remove");
            row.Controls.Add(remove);
            Controls.Add(row);
        }

        Button AddSave() { return Press("save", "Save", 20, 40); }

        Button Press(string name, string text, int x, int y)
        {
            var button = new Button { Name = name, Text = text, Bounds = new Rectangle(x, y, 100, 30) };
            button.Click += (s, e) => Did(name);
            Controls.Add(button);
            return button;
        }

        TextBox Field(string label, string name, string spoken, int y, bool secret)
        {
            Controls.Add(new Label { Text = label, Bounds = new Rectangle(20, y + 3, 84, 20) });
            var box = new TextBox { Name = name, AccessibleName = spoken, Bounds = new Rectangle(110, y, 400, 24), UseSystemPasswordChar = secret };
            Controls.Add(box);
            return box;
        }

        void Did(string part)
        {
            last.Text = "Last: " + part;
            Told.Tell("click", "part", part);
        }

        void OpenLate()
        {
            var later = new System.Windows.Forms.Timer { Interval = DialogDelayMs };
            later.Tick += (s, e) => { later.Dispose(); using (var dialog = new EntryDialog()) dialog.ShowDialog(this); Told.Tell("closed"); };
            later.Start();
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Activate();
            Tell("ready");
        }

        /// Where the parts really are, in pixels of the screen, and what is in the fields; of the password only how long it is.
        void Tell(string what)
        {
            var parts = new Dictionary<string, object>();
            var texts = new Dictionary<string, object>();
            int secret = 0;
            foreach (Control part in Controls)
            {
                if (part.Name.Length == 0) continue;
                var place = part.RectangleToScreen(new Rectangle(Point.Empty, part.Size));
                parts[part.Name] = new[] { place.X, place.Y, place.Width, place.Height };
                if (part is TextBox && part.Name != "password") texts[part.Name] = part.Text;
                if (part.Name == "password") secret = part.Text.Length;
            }
            Told.Tell(what, "hwnd", Handle.ToInt64(), "pid", System.Diagnostics.Process.GetCurrentProcess().Id, "parts", parts, "texts", texts, "secret", secret);
        }

        void Obey(string command)
        {
            var words = command.Split(' ');
            bool on = words.Length > 1 && words[1] == "on";
            switch (words[0])
            {
                case "wander": wander.Enabled = on; break;
                case "slow": slow.Slow = on; break;
                case "work":
                    if (on && !working) BeginInvoke(new Action(Work));
                    working = on;
                    break;
                case "lag": Presses.Lag = int.Parse(words[1]); break;
                case "rename": save.Text = "Delete all"; break;
                case "rebuild": Controls.Remove(save); save.Dispose(); save = AddSave(); break;
                case "state": Tell("state"); return;
                case "quit": Close(); return;
                case "freeze":
                    // Told before: afterwards nobody can say anything for a while.
                    Told.Tell("done", "command", command);
                    Thread.Sleep(int.Parse(words[1]));
                    Told.Tell("thawed");
                    return;
                default: Told.Tell("unknown", "command", command); return;
            }
            Told.Tell("done", "command", command);
        }

        /// Everything that comes is done within a millisecond, and in between the thread works instead of waiting.
        void Work()
        {
            while (working && !IsDisposed)
            {
                Thread.SpinWait(20000);
                Application.DoEvents();
            }
        }

        public void Listen()
        {
            var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            new Thread(() =>
            {
                string line;
                while ((line = input.ReadLine()) != null)
                {
                    string command = line.Trim();
                    // At once: the thread of the window may still be busy with being slow.
                    if (command == "slow off") slow.Slow = false;
                    if (command.Length > 0 && IsHandleCreated) BeginInvoke(new Action(() => Obey(command)));
                }
            }) { IsBackground = true }.Start();
        }
    }

    /// Without a border; as an overlay it lets clicks through like Void Code's gold frame.
    class Bare : Form
    {
        readonly bool overlay;
        public Bare(Rectangle place, bool overlay)
        {
            this.overlay = overlay;
            Text = overlay ? "Test overlay" : "Test cover";
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = place;
            ShowInTaskbar = false;
            TopMost = true;
            BackColor = Color.Goldenrod;
            if (overlay) Opacity = 0.15;
            Shown += (s, e) => { Bounds = place; Told.Tell("ready", "hwnd", Handle.ToInt64(), "place", new[] { Left, Top, Width, Height }); };
        }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get
            {
                var p = base.CreateParams;
                p.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
                if (overlay) p.ExStyle |= 0x00080000 | 0x20; // WS_EX_LAYERED | WS_EX_TRANSPARENT
                return p;
            }
        }
        /// Windows makes every window as wide as one with a title bar has to be (136 pixels), so a small cover would hide
        /// more than it was asked to.
        protected override void WndProc(ref Message m)
        {
            base.WndProc(ref m);
            if (m.Msg == 0x24 /* WM_GETMINMAXINFO */)
            {
                Marshal.WriteInt32(m.LParam, 24, 1); // ptMinTrackSize
                Marshal.WriteInt32(m.LParam, 28, 1);
            }
        }
    }

    /// A hand on the mouse, as Windows sees one: small moves from where the pointer is, every few milliseconds, never the same
    /// twice; with "clicks on" it also presses now and then. It knows where its pointer ought to be when nobody else takes
    /// it, and notices when a move of its own does nothing, because somebody holds it back. "press" and "nudge" do one thing
    /// with a hand that otherwise rests.
    static class Hand
    {
        // INPUT of a 64-bit program, as far as a mouse needs it.
        [StructLayout(LayoutKind.Explicit, Size = 40)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public int dx; [FieldOffset(12)] public int dy; [FieldOffset(20)] public uint flags; [FieldOffset(32)] public IntPtr mark; }
        [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, ref INPUT input, int size);
        [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint what, uint number, int[] value, uint flags);
        [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint what, uint number, IntPtr value, uint flags);
        [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
        static readonly Queue<string> Commands = new Queue<string>();
        /// Goes along with each press, plus its number. Computer Use marks its own with 0x766F....
        public const long Mark = 0x4A000000;

        static void Mouse(uint flags, int dx, int dy, int number = 0)
        {
            var input = new INPUT { type = 0, dx = dx, dy = dy, flags = flags, mark = new IntPtr(number == 0 ? 0 : Mark + number) };
            if (SendInput(1, ref input, 40) != 1) Told.Tell("error", "message", "Windows refused the hand: " + Marshal.GetLastWin32Error());
        }

        public static int Run(Rectangle place)
        {
            // It moves the real mouse and changes its speed: only on the build machine.
            if (Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true" || IntPtr.Size != 8) { Told.Tell("error", "message", "only on GitHub"); return 1; }
            timeBeginPeriod(1);
            // One pixel for each step of the mouse, no acceleration, so that it knows how far it went.
            SystemParametersInfo(0x04 /* SPI_SETMOUSE */, 0, new[] { 0, 0, 0 }, 0);
            SystemParametersInfo(0x71 /* SPI_SETMOUSESPEED */, 0, new IntPtr(10), 0);
            new Thread(() => Move(place)) { IsBackground = true, Priority = ThreadPriority.AboveNormal }.Start();
            Told.Tell("ready", "hwnd", 0, "place", new[] { place.X, place.Y, place.Width, place.Height });
            var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            string line;
            while ((line = input.ReadLine()) != null) lock (Commands) Commands.Enqueue(line.Trim());
            return 0;
        }

        static void Move(Rectangle place)
        {
            var random = new Random(7);
            var clock = System.Diagnostics.Stopwatch.StartNew();
            bool moving = false, clicks = false;
            Point mine = Cursor.Position;
            int vx = 5, vy = 2, moves = 0, kept = 0, presses = 0;
            double keptSince = -1, longest = 0, pressAt = 0;
            Action press = () =>
            {
                double now = Told.Now;
                presses++;
                Mouse(0x0002 /* left down */, 0, 0, presses);
                Told.Tell("press", "n", presses, "x", mine.X, "y", mine.Y, "ms", now);
                Thread.Sleep(random.Next(20, 50));
                Mouse(0x0004 /* left up */, 0, 0, presses);
            };
            for (;;)
            {
                string command = null;
                lock (Commands) if (Commands.Count > 0) command = Commands.Dequeue();
                if (command == "where")
                {
                    // Asked between two clicks: the pointer is where this hand has got to, or somebody left it elsewhere.
                    var now = Cursor.Position;
                    Told.Tell("where", "x", now.X, "y", now.Y, "off", Math.Max(Math.Abs(now.X - mine.X), Math.Abs(now.Y - mine.Y)), "moves", moves, "kept", kept, "longest", Math.Round(longest), "presses", presses);
                    mine = now;
                }
                else if (command != null)
                {
                    if (command.StartsWith("move ")) { moving = command.EndsWith("on"); mine = Cursor.Position; }
                    if (command == "press") press();
                    if (command.StartsWith("nudge "))
                    {
                        var by = Array.ConvertAll(command.Substring(6).Split(','), int.Parse);
                        Mouse(0x0001 /* move */, by[0], by[1]);
                        mine.Offset(by[0], by[1]);
                    }
                    if (command.StartsWith("clicks ")) { clicks = command.EndsWith("on"); pressAt = clock.Elapsed.TotalMilliseconds + 200; }
                    Told.Tell("done", "command", command);
                }
                if (!moving) { Thread.Sleep(2); continue; }

                if (random.Next(6) == 0) { vx = random.Next(-9, 10); vy = random.Next(-5, 6); }
                if (mine.X < place.Left) vx = Math.Abs(vx) + 1;
                if (mine.X > place.Right) vx = -Math.Abs(vx) - 1;
                if (mine.Y < place.Top) vy = Math.Abs(vy) + 1;
                if (mine.Y > place.Bottom) vy = -Math.Abs(vy) - 1;
                if (vx == 0 && vy == 0) vx = 3;
                var before = Cursor.Position;
                double at = clock.Elapsed.TotalMilliseconds;
                Mouse(0x0001 /* move */, vx, vy);
                mine.Offset(vx, vy);
                moves++;
                if (Cursor.Position == before)
                {
                    kept++;
                    if (keptSince < 0) keptSince = at;
                    longest = Math.Max(longest, clock.Elapsed.TotalMilliseconds - keptSince);
                }
                else keptSince = -1;
                if (clicks && clock.Elapsed.TotalMilliseconds >= pressAt)
                {
                    press();
                    pressAt = clock.Elapsed.TotalMilliseconds + random.Next(150, 400);
                }
                Thread.Sleep(random.Next(1, 9));
            }
        }
    }

    static class Start
    {
        [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

        static string Option(string[] args, string name)
        {
            int i = Array.IndexOf(args, name);
            return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
        }
        static int[] Numbers(string text, int count)
        {
            var numbers = Array.ConvertAll(text.Split(','), int.Parse);
            if (numbers.Length != count) throw new ArgumentException("expected " + count + " numbers: " + text);
            return numbers;
        }

        [STAThread]
        static int Main(string[] args)
        {
            try
            {
                Told.Log = Option(args, "--log");
                if (Array.IndexOf(args, "--legacy") >= 0)
                    foreach (string which in new[] { "", ".2", ".3", ".4" }) AppContext.SetSwitch("Switch.UseLegacyAccessibilityFeatures" + which, true);
                SetProcessDPIAware();
                Application.EnableVisualStyles();
                Application.AddMessageFilter(new Presses());
                Application.ThreadException += (s, e) => Told.Tell("error", "message", e.Exception.ToString());
                if (Array.IndexOf(args, "--overlay") >= 0) { Application.Run(new Bare(SystemInformation.VirtualScreen, true)); return 0; }
                string hand = Option(args, "--hand");
                if (hand != null) { var h = Numbers(hand, 4); return Hand.Run(new Rectangle(h[0], h[1], h[2], h[3])); }
                string cover = Option(args, "--cover");
                if (cover != null) { var c = Numbers(cover, 4); Application.Run(new Bare(new Rectangle(c[0], c[1], c[2], c[3]), false)); return 0; }
                var at = Numbers(Option(args, "--at") ?? "60,40", 2);
                var window = new TestWindow(Option(args, "--title") ?? "Void Code test window", new Point(at[0], at[1]), Array.IndexOf(args, "--row") >= 0);
                window.Listen();
                Application.Run(window);
                return 0;
            }
            catch (Exception e)
            {
                Told.Tell("error", "message", e.ToString());
                return 1;
            }
        }
    }
}
