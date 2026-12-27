// Tests for engine/UiaElements.cs with Windows' real UI Automation library, but without a window or a screen: the
// elements are providers inside this process. Compiled together with the engine's files (computer-use-engine.test.mjs),
// whose own Main is never run. Prints "ok <name>" per case, ends with 1 when one fails.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Automation.Provider;

namespace VoidCode.ComputerUse
{
    static class UiaElementsTest
    {
        /// An element of an app, as an app describes it to Windows.
        class Given : IRawElementProviderFragmentRoot, IToggleProvider, ISelectionItemProvider, IExpandCollapseProvider, IInvokeProvider, IValueProvider
        {
            static int last;
            readonly int id = ++last;
            public Given Around;
            public readonly List<Given> Inside = new List<Given>();
            public readonly Dictionary<int, object> Properties = new Dictionary<int, object>();
            public readonly HashSet<int> Patterns = new HashSet<int>();
            public System.Windows.Rect Place = new System.Windows.Rect(10, 20, 80, 20);
            public string Text = "";
            public bool Gone;
            public int SlowMs;
            public static int Asked;

            public Given(ControlType type, string name)
            {
                Properties[AutomationElement.ControlTypeProperty.Id] = type.Id;
                Properties[AutomationElement.NameProperty.Id] = name;
                Properties[AutomationElement.IsControlElementProperty.Id] = true;
                Properties[AutomationElement.IsEnabledProperty.Id] = true;
            }
            public Given With(AutomationProperty property, object value) { Properties[property.Id] = value; return this; }
            public Given Can(AutomationPattern pattern) { Patterns.Add(pattern.Id); return this; }
            public Given Add(params Given[] parts) { foreach (var part in parts) { part.Around = this; Inside.Add(part); } return this; }

            public ProviderOptions ProviderOptions { get { return ProviderOptions.ServerSideProvider; } }
            public object GetPatternProvider(int pattern) { return Patterns.Contains(pattern) ? this : null; }
            public object GetPropertyValue(int property)
            {
                if (Gone) throw new ElementNotAvailableException();
                Interlocked.Increment(ref Asked);
                if (SlowMs > 0 && property == AutomationElement.NameProperty.Id) Thread.Sleep(SlowMs);
                object value;
                return Properties.TryGetValue(property, out value) ? value : null;
            }
            public IRawElementProviderSimple HostRawElementProvider { get { return null; } }
            public IRawElementProviderFragment Navigate(NavigateDirection direction)
            {
                if (Gone) throw new ElementNotAvailableException();
                int at = Around != null ? Around.Inside.IndexOf(this) : -1;
                switch (direction)
                {
                    case NavigateDirection.Parent: return Around;
                    case NavigateDirection.FirstChild: return Inside.Count > 0 ? Inside[0] : null;
                    case NavigateDirection.LastChild: return Inside.Count > 0 ? Inside[Inside.Count - 1] : null;
                    case NavigateDirection.NextSibling: return Around != null && at + 1 < Around.Inside.Count ? Around.Inside[at + 1] : null;
                    default: return at > 0 ? Around.Inside[at - 1] : null;
                }
            }
            public int[] GetRuntimeId() { return new[] { 42, 7643, id }; }
            public System.Windows.Rect BoundingRectangle { get { return Place; } }
            public IRawElementProviderSimple[] GetEmbeddedFragmentRoots() { return null; }
            public void SetFocus() { throw new Exception("nobody may set the focus"); }
            public IRawElementProviderFragmentRoot FragmentRoot { get { var top = this; while (top.Around != null) top = top.Around; return top; } }
            public IRawElementProviderFragment ElementProviderFromPoint(double x, double y) { return null; }
            public IRawElementProviderFragment GetFocus() { return null; }

            static void Never() { throw new Exception("the engine only looks"); }
            public ToggleState State; public ToggleState ToggleState { get { return State; } } public void Toggle() { Never(); }
            public bool Selected; public bool IsSelected { get { return Selected; } } public void Select() { Never(); } public void AddToSelection() { Never(); } public void RemoveFromSelection() { Never(); } public IRawElementProviderSimple SelectionContainer { get { return null; } }
            public ExpandCollapseState Open; public ExpandCollapseState ExpandCollapseState { get { return Open; } } public void Expand() { Never(); } public void Collapse() { Never(); }
            public void Invoke() { Never(); }
            public string Value { get { if (Gone || Text == null) throw new Exception("not readable"); return Text; } } public bool IsReadOnly { get { return false; } } public void SetValue(string value) { Never(); }
        }

        [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
        [System.Runtime.InteropServices.DllImport("user32.dll")] static extern int GetMessage(byte[] message, IntPtr window, uint first, uint last);

        static readonly UiaSource Source = new UiaSource(p => IntPtr.Zero);
        static ElementInfo Top(Given given) { return Source.Refresh(new ElementInfo { Handle = AutomationElement.FromLocalProvider(given) }); }
        static void Is(bool condition, string what) { if (!condition) throw new Exception(what); }
        static void Same(string got, string expected) { Is(got == expected, "got <" + got + ">, expected <" + expected + ">"); }
        static string Lines(List<ElementInfo> list) { return string.Join(" | ", list.ConvertAll(e => (e.Role + " " + e.Name + " " + e.State).Trim())); }

        static void Main()
        {
            var cases = new Dictionary<string, Action>
            {
                { "loading: several threads at once, every one waits until all of it is there", () =>
                    {
                        Exception error = null;
                        var threads = new List<Thread>();
                        for (int i = 0; i < 4; i++) threads.Add(new Thread(() => { try { UiaSource.Ready(); } catch (Exception e) { error = e; } }));
                        threads.ForEach(t => t.Start());
                        threads.ForEach(t => t.Join());
                        if (error != null) throw error;
                        Is(Array.Exists(AppDomain.CurrentDomain.GetAssemblies(), a => a.GetName().Name == "UIAutomationClientsideProviders"), "the parts for classic windows are loaded");
                    } },
                { "all the properties of an element in one question", () =>
                    {
                        var e = Top(new Given(ControlType.Button, " Save\u00A0all ") { Place = new System.Windows.Rect(10.4, 20.6, 80, 20) }.Can(InvokePattern.Pattern).With(AutomationElement.HasKeyboardFocusProperty, true));
                        Same(e.Role + "," + e.Name + "," + e.Frame + "," + e.Enabled + "," + e.Offscreen + "," + e.Focused + "," + e.Password + "," + e.Clickable,
                            "button,Save all,{X=10,Y=21,Width=80,Height=20},True,False,True,False,True");
                        Is(e.Id.StartsWith("42.7643."), e.Id);
                    } },
                { "what an app leaves out or answers with an error does not end the list", () =>
                    {
                        var bare = new Given(ControlType.Edit, null) { Place = System.Windows.Rect.Empty };
                        bare.Properties.Clear();
                        var e = Top(bare);
                        Same(e.Role + "," + e.Name + "," + e.Frame.IsEmpty + "," + e.Enabled + "," + e.State, "custom,,True,True,");
                        var gone = new Given(ControlType.Button, "Gone");
                        var top = Top(new Given(ControlType.Window, "App").Add(new Given(ControlType.Button, "One"), gone));
                        var known = Source.Children(top, false)[1];
                        gone.Gone = true;
                        Is(Source.Refresh(known) == null || Source.Refresh(known).Name == "", "gone");
                        Is(Source.Children(known, false).Count == 0, "nothing inside");
                    } },
                { "a button whose window is gone is gone, also while its app goes on describing it", () =>
                    {
                        var known = Top(new Given(ControlType.Button, "Save"));
                        Is(Source.Refresh(known) != null, "still there");
                        known.Own = 0x7FFFFFF0; // no window has this number
                        Is(Source.Refresh(known) == null, "gone");
                    } },
                { "a thread that waits for messages rests, one that works does not, and an unknown one counts as resting", () =>
                    {
                        uint waits = 0, works = 0;
                        bool stop = false;
                        var threads = new[] { new Thread(() => { waits = GetCurrentThreadId(); GetMessage(new byte[64], IntPtr.Zero, 0, 0); }), new Thread(() => { works = GetCurrentThreadId(); while (!Volatile.Read(ref stop)) { } }) };
                        foreach (var t in threads) { t.IsBackground = true; t.Start(); }
                        Thread.Sleep(300);
                        try
                        {
                            Is(!Busy.Now(waits) && Busy.Now(works) && !Busy.Now(4294967200), "waits " + Busy.Now(waits) + ", works " + Busy.Now(works));
                            // Both ways say the same, and the one for a single thread is there and quick.
                            Is(Busy.Alone(waits) == false && Busy.Alone(works) == true && Busy.Alone(4294967200) == null, "alone");
                            Is(!Busy.Listed(waits) && Busy.Listed(works) && !Busy.Listed(4294967200), "listed");
                            var times = new List<double>();
                            for (int i = 0; i < 100; i++) { var clock = System.Diagnostics.Stopwatch.StartNew(); Busy.Alone(waits); times.Add(clock.Elapsed.TotalMilliseconds); }
                            times.Sort();
                            Is(times[50] < 0.2, "the median of asking about one thread takes " + times[50] + " ms");
                        }
                        finally { Volatile.Write(ref stop, true); }
                    } },
                { "states: checked, selected, open; nothing where there is no such thing", () =>
                    {
                        var top = Top(new Given(ControlType.Window, "App").Add(
                            new Given(ControlType.CheckBox, "On") { State = ToggleState.On }.Can(TogglePattern.Pattern),
                            new Given(ControlType.CheckBox, "Off") { State = ToggleState.Off }.Can(TogglePattern.Pattern),
                            new Given(ControlType.CheckBox, "Half") { State = ToggleState.Indeterminate }.Can(TogglePattern.Pattern),
                            new Given(ControlType.TabItem, "Here") { Selected = true }.Can(SelectionItemPattern.Pattern),
                            new Given(ControlType.ComboBox, "Shut") { Open = ExpandCollapseState.Collapsed }.Can(ExpandCollapsePattern.Pattern),
                            new Given(ControlType.MenuItem, "Open") { Open = ExpandCollapseState.Expanded }.Can(ExpandCollapsePattern.Pattern),
                            new Given(ControlType.Button, "Plain")));
                        Same(Lines(Source.Children(top, false)), "checkbox On checked | checkbox Off | checkbox Half mixed | tab Here selected | combobox Shut collapsed | menuitem Open expanded | button Plain");
                    } },
                { "only controls, and what a wrapper holds instead of it", () =>
                    {
                        var wrapper = new Given(ControlType.Pane, "Wrapper").With(AutomationElement.IsControlElementProperty, false).Add(new Given(ControlType.Button, "Inside"));
                        Same(Lines(Source.Children(Top(new Given(ControlType.Window, "App").Add(wrapper)), false)), "button Inside");
                    } },
                { "a whole tree, and the numbers stay the same the next time", () =>
                    {
                        var app = new Given(ControlType.Window, "App") { Place = new System.Windows.Rect(0, 0, 500, 400) };
                        app.Add(new Given(ControlType.Pane, "") { Place = app.Place }.Add(new Given(ControlType.Button, "Save"), new Given(ControlType.Edit, "Title"), new Given(ControlType.Text, "Label")));
                        var refs = new ElementRefs();
                        for (int round = 0; round < 2; round++)
                        {
                            var tree = new TreeRead();
                            tree.Run(new Here(Source), new List<ElementInfo> { Top(app) }, () => 0);
                            var found = tree.Found(false);
                            found.ForEach(refs.Remember);
                            Is(tree.Complete, "complete");
                            Same(string.Join(" ", found.ConvertAll(e => e.Ref + e.Name)), "1Save 2Title");
                        }
                    } },
                { "a list of a thousand rows, from the top and scrolled: only what can be seen", () =>
                    {
                        foreach (int from in new[] { 0, 500 })
                        {
                            var list = new Given(ControlType.List, "Rows") { Place = new System.Windows.Rect(0, 0, 200, 200) };
                            for (int i = 0; i < 1000; i++)
                                list.Add(new Given(ControlType.ListItem, "Row " + i) { Place = new System.Windows.Rect(0, (i - from) * 20, 200, 20) }.With(AutomationElement.IsOffscreenProperty, i < from || i >= from + 10));
                            Given.Asked = 0;
                            var top = Top(list);
                            var clock = System.Diagnostics.Stopwatch.StartNew();
                            var rows = Source.Children(top, true);
                            Console.WriteLine("  from row " + from + ": " + Given.Asked + " questions to the app, " + clock.ElapsedMilliseconds + " ms");
                            Is(rows.Count == 10 && rows[0].Name == "Row " + from, rows.Count + " rows, first " + rows[0].Name);
                            Is(from > 0 || Given.Asked < 400, Given.Asked + " questions");
                        }
                    } },
                { "what is in a field: only so much of it, never a password", () =>
                    {
                        var field = new Given(ControlType.Edit, "Note") { Text = new string('a', 2000) }.Can(ValuePattern.Pattern);
                        Is(Source.Value(Top(field), 500).Length == 500, "length");
                        var secret = new Given(ControlType.Edit, "Password") { Text = "hunter2" }.Can(ValuePattern.Pattern).With(AutomationElement.IsPasswordProperty, true);
                        var e = Top(secret);
                        Is(e.Password && Source.Value(e, 500) == null, "a password was read");
                        Is(Source.Value(Top(new Given(ControlType.Button, "Save")), 500) == null, "a button has none");
                        Is(string.IsNullOrEmpty(Source.Value(Top(new Given(ControlType.Edit, "Broken") { Text = null }.Can(ValuePattern.Pattern)), 500)), "one that cannot be read has nothing in it");
                    } },
                { "around an element: up to the top", () =>
                    {
                        var top = Top(new Given(ControlType.Window, "App").Add(new Given(ControlType.Group, "Options").Add(new Given(ControlType.Button, "Save"))));
                        var save = Source.Children(Source.Children(top, false)[0], false)[0];
                        Same(Source.Parent(save).Name + " " + Source.Parent(Source.Parent(save)).Name, "Options App");
                    } },
                { "one element that takes seconds for its name: the engine waits no longer than it wants to", () =>
                    {
                        var app = new Given(ControlType.Window, "App") { Place = new System.Windows.Rect(0, 0, 500, 400) };
                        app.Add(new Given(ControlType.Button, "Fast"), new Given(ControlType.Pane, "") { Place = app.Place }.Add(new Given(ControlType.Button, "Slow") { SlowMs = 1500 }));
                        var tree = new TreeRead();
                        var top = Top(app);
                        var clock = System.Diagnostics.Stopwatch.StartNew();
                        bool done = Aside.Run(() => tree.Run(new Here(Source), new List<ElementInfo> { top }, () => clock.ElapsedMilliseconds), 300, () => { });
                        tree.Close();
                        Is(!done && clock.ElapsedMilliseconds < 900, "done " + done + " after " + clock.ElapsedMilliseconds + " ms");
                        Same(Lines(tree.Found(false)), "button Fast");
                    } },
            };
            int failed = 0;
            foreach (var test in cases)
            {
                try { test.Value(); Console.WriteLine("ok " + test.Key); }
                catch (Exception e) { failed++; Console.WriteLine("FAILED " + test.Key + ": " + e.GetType().Name + " " + e.Message); }
            }
            Environment.Exit(failed > 0 ? 1 : 0);
        }

        /// The real source with a screen of a fixed size.
        class Here : IElementSource
        {
            readonly UiaSource source;
            public Here(UiaSource source) { this.source = source; }
            public List<ElementInfo> Children(ElementInfo parent, bool visibleOnly) { return source.Children(parent, visibleOnly); }
            public ElementInfo Refresh(ElementInfo e) { return source.Refresh(e); }
            public ElementInfo At(Point point) { return null; }
            public ElementInfo Older(Point point) { return null; }
            public ElementInfo Parent(ElementInfo e) { return source.Parent(e); }
            public long WindowAt(Point point) { return 0; }
            public Rectangle Screen { get { return new Rectangle(0, 0, 1000, 800); } }
        }
    }
}
