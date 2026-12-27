// Tests for engine/Elements.cs without a screen: the windows and what Windows says about them are made up here.
// computer-use-engine.test.mjs compiles the two files together and runs them; prints "ok <name>" per case, ends with 1
// when one fails.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Threading;

namespace VoidCode.ComputerUse
{
    static class ElementsTest
    {
        const long App = 1, Dialog = 2, Frame = 9;

        class Part
        {
            public ElementInfo Info;
            public Part Around;
            public readonly List<Part> Inside = new List<Part>();
            public bool Gone;
            public Part Add(string role, string name, int x, int y, int w = 80, int h = 20, Action<ElementInfo> more = null)
            {
                var part = new Part { Around = this, Info = Make(role, name, new Rectangle(x, y, w, h), this.Info.Window) };
                if (more != null) more(part.Info);
                Inside.Add(part);
                return part;
            }
            static int last;
            public static ElementInfo Make(string role, string name, Rectangle frame, long window)
            {
                return new ElementInfo { Id = "7." + ++last, Role = role, Name = name, Frame = frame, Window = window };
            }
        }

        /// Windows as a list, front to back; what is at a point is the innermost part of the first one there.
        class Desk : IElementSource
        {
            public readonly List<Part> Windows = new List<Part>();
            public readonly Dictionary<object, Part> Parts = new Dictionary<object, Part>();
            public int Asked, OneByOne;
            public Action<ElementInfo> BeforeChildren = e => { };
            public Func<Point, ElementInfo> SaysAt;   // instead of what is there
            public Func<Point, ElementInfo> SaysOlder = point => null;   // what the app says when it is asked the old way
            public Action Pause = () => { };

            public Part Window(long id, int x, int y, int w, int h)
            {
                var part = new Part { Info = Part.Make("window", "Window " + id, new Rectangle(x, y, w, h), id) };
                Windows.Add(part);
                return part;
            }
            Part Of(ElementInfo e) { return (Part)e.Handle; }
            // Apps hand out copies: what the engine keeps does not change by itself.
            public ElementInfo Copy(Part p)
            {
                if (p == null || p.Gone) return null;
                var i = p.Info;
                return new ElementInfo { Id = i.Id, Role = i.Role, Name = i.Name, State = i.State, Frame = i.Frame, Offscreen = i.Offscreen, Password = i.Password, Focused = i.Focused, Clickable = i.Clickable, Enabled = i.Enabled, Window = i.Window, WindowEnabled = i.WindowEnabled, Handle = p };
            }
            public List<ElementInfo> Children(ElementInfo parent, bool visibleOnly)
            {
                BeforeChildren(parent);
                Asked++;
                var parts = Of(parent).Inside.FindAll(p => !p.Gone);
                Func<List<ElementInfo>> all = () => parts.FindAll(p => !visibleOnly || !p.Info.Offscreen).ConvertAll(Copy);
                if (!visibleOnly) return all();
                int at = 0;
                return Rows.Seen(parent.Frame, () => { OneByOne++; return parts.Count > 0 ? Copy(parts[at]) : null; }, row => { OneByOne++; return ++at < parts.Count ? Copy(parts[at]) : null; }, all);
            }
            public ElementInfo Refresh(ElementInfo e)
            {
                var now = Copy(Of(e));
                if (now != null && now.Frame == e.Frame) now.Clip = e.Clip;
                return now;
            }
            public ElementInfo At(Point point)
            {
                if (SaysAt != null) return SaysAt(point);
                foreach (var window in Windows)
                {
                    if (!window.Info.Frame.Contains(point)) continue;
                    var part = window;
                    for (Part next = part; next != null; ) { part = next; next = part.Inside.FindLast(p => !p.Gone && !p.Info.Offscreen && p.Info.Frame.Contains(point)); }
                    return Copy(part);
                }
                return null;
            }
            public ElementInfo Older(Point point) { return SaysOlder(point); }
            public ElementInfo Parent(ElementInfo e) { return Copy(Of(e).Around); }
            public long WindowAt(Point point)
            {
                foreach (var window in Windows) if (window.Info.Window != Frame && window.Info.Frame.Contains(point)) return window.Info.Window;
                return 0;
            }
            public Rectangle Screen { get { return new Rectangle(0, 0, 1000, 800); } }

            public TreeRead Read(params long[] only) { return Read(() => 0, only); }
            public TreeRead Read(Func<long> clock, params long[] only)
            {
                var tree = new TreeRead();
                tree.Run(this, Windows.FindAll(w => only.Length == 0 ? w.Info.Window != Frame : Array.IndexOf(only, w.Info.Window) >= 0).ConvertAll(Copy), clock);
                return tree;
            }
            public Locator Look() { return new Locator(this, ms => Pause(), window => Read(window)); }
            public Located Name(string name, string role = "") { return Look().Named(Read(), name, role); }
        }

        /// A window with what most cases need: two buttons, a field, a menu bar.
        static Desk Plain(out Part window)
        {
            var desk = new Desk();
            window = desk.Window(App, 100, 100, 600, 500);
            window.Add("button", "Save", 120, 400).Add("text", "Save", 140, 402, 30, 16);
            window.Add("button", "Cancel", 220, 400);
            window.Add("textbox", "", 120, 200, 300);
            return desk;
        }
        static Desk Plain() { Part window; return Plain(out window); }

        /// An open menu of Windows Forms: a window of its own whose entries say that they are inside "File" of the menu bar, and
        /// of which Windows names only the whole menu at a point. Asked the old way it names the entry.
        static Desk Menu(out Part menu)
        {
            Part window;
            var desk = Plain(out window);
            var file = window.Add("menubar", "", 100, 130, 600, 20).Add("menuitem", "File", 100, 130, 50, 20);
            menu = desk.Window(Dialog, 100, 150, 140, 70);
            menu.Info.Role = "toolbar";
            menu.Info.Name = "FileDropDown";
            foreach (string name in new[] { "New...", "Delete" }) menu.Add("menuitem", name, 102, 152 + 22 * menu.Inside.Count, 136, 22).Around = file;
            desk.Windows.Reverse();
            var whole = menu;
            desk.SaysAt = point => desk.Copy(whole);
            desk.SaysOlder = point => { var entry = whole.Inside.Find(p => p.Info.Frame.Contains(point)); return entry == null ? null : Said("menuitem", entry.Info.Name, entry.Info.Frame); };
            return desk;
        }
        static ElementInfo Said(string role, string name, Rectangle frame) { return new ElementInfo { Role = role, Name = name, Frame = frame }; }

        const long Move = 0x200, Down = 0x201, Up = 0x202, Wheel = 0x20A;
        static void Is(bool condition, string what) { if (!condition) throw new Exception(what); }
        static string Names(List<ElementInfo> list) { return string.Join(", ", list.ConvertAll(e => e.Role + " " + e.Name)); }
        static void Same(string got, string expected) { Is(got == expected, "got <" + got + ">, expected <" + expected + ">"); }
        static void No(Located result, string reason) { Is(!result.Found && result.Reason == reason, "found " + result.Found + ", reason " + result.Reason + " instead of " + reason); }
        static Located Yes(Located result, int x, int y, bool confirmed = true)
        {
            Is(result.Found && result.Reason == null, "not found: " + result.Reason);
            Is(result.Point == new Point(x, y), "at " + result.Point);
            Is(result.Confirmed == confirmed, "confirmed " + result.Confirmed);
            return result;
        }

        static void Main()
        {
            var cases = new Dictionary<string, Action>
            {
                // ---- the list ----
                { "the list names what can be used, in the order of the windows; labels only when asked for", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        var bar = window.Add("titlebar", "Window", 100, 100, 600, 30);
                        bar.Add("menubar", "System", 100, 100, 20, 20).Add("menuitem", "System", 100, 100, 20, 20);
                        bar.Add("button", "Close", 660, 100, 40, 30);
                        window.Add("pane", "", 100, 450, 600, 100).Add("group", "Options", 110, 460, 300, 80).Add("checkbox", "Read only", 120, 470);
                        window.Add("text", "Name:", 120, 180);
                        window.Add("button", "", 300, 400);
                        window.Add("image", "Logo", 500, 400);
                        window.Add("image", "Play", 600, 400, 40, 40, e => e.Clickable = true);
                        window.Add("link", "Below", 120, 900, 80, 20);
                        Same(Names(desk.Read().Found(false)), "button Save, button Cancel, textbox , button Close, checkbox Read only, image Play");
                        Is(Names(desk.Read().Found(true)).Contains("text Name:"), "labels");
                        Is(desk.Read().Complete, "complete");
                    } },
                { "a dialog inside its window's tree is read once, as the window it is", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        var dialog = desk.Window(Dialog, 200, 200, 200, 100);
                        dialog.Add("button", "OK", 220, 260);
                        window.Inside.Insert(0, dialog);
                        var found = desk.Read().Found(false);
                        Same(Names(found), "button Save, button Cancel, textbox , button OK");
                        Is(found[3].Window == Dialog, "window " + found[3].Window);
                    } },
                { "of a thousand rows only the visible ones are asked for", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        var list = window.Add("list", "Rows", 450, 200, 200, 200);
                        for (int i = 0; i < 1000; i++) { int y = 200 + i * 20; list.Add("listitem", "Row " + i, 450, y, 200, 20, e => e.Offscreen = y >= 400); }
                        var rows = desk.Read().Found(false).FindAll(e => e.Role == "listitem");
                        Is(rows.Count == 10 && desk.OneByOne <= 12, rows.Count + " rows, asked " + desk.OneByOne);
                    } },
                { "scrolled to the end, and with a header above: the same rows as on the screen", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        var table = window.Add("table", "Files", 450, 200, 200, 200);
                        table.Add("header", "", 450, 200, 200, 20).Add("columnheader", "Name", 450, 200);
                        for (int i = 0; i < 100; i++) { int y = 220 + (i - 91) * 20; table.Add("row", "File " + i, 450, y, 200, 20, e => e.Offscreen = y < 220); }
                        Same(Names(desk.Read().Found(false).FindAll(e => e.Role == "row" || e.Role == "columnheader")).Replace("row File ", ""), "columnheader Name, 91, 92, 93, 94, 95, 96, 97, 98, 99");
                    } },
                { "a row that is half out of its list is clicked where it can be seen", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        var list = window.Add("list", "Rows", 450, 200, 200, 30);
                        list.Add("listitem", "One", 450, 200, 200, 20);
                        list.Add("listitem", "Two", 450, 220, 200, 20);
                        Yes(desk.Name("Two"), 550, 225);
                    } },
                { "the limits: time, number, depth; what was read until then is there", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        for (int i = 0; i < 50; i++) window.Add("pane", "", 100, 100, 600, 500).Add("button", "B" + i, 120, 400);
                        long time = 0;
                        desk.BeforeChildren = e => time += 100;
                        var late = desk.Read(() => time);
                        Is(!late.Complete && late.Calls == 7 && late.Found(false).Count == 9, late.Calls + " calls, " + late.Found(false).Count);
                        desk.BeforeChildren = e => { };
                        for (int i = 0; i < 5000; i++) window.Add("pane", "", 100, 100, 600, 500).Add("button", "C" + i, 120, 400);
                        var many = desk.Read();
                        Is(!many.Complete && many.Nodes < 6000 && many.Calls == 1, many.Nodes + " nodes, " + many.Calls + " calls");
                        var deep = Plain(out window);
                        for (int i = 0; i < 100; i++) window = window.Add("pane", "", 100, 100, 600, 500);
                        Is(!deep.Read().Complete && deep.Asked < 70, deep.Asked + " asked");
                    } },
                { "what is out of sight is looked into last and only for a while", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        window.Add("group", "", 0, 0, 0, 0).Add("button", "Inside", 300, 300);
                        for (int i = 0; i < 100; i++) window.Add("group", "", 100, 2000, 80, 20, e => e.Offscreen = true);
                        window.Add("pane", "", 100, 100, 600, 500).Add("button", "Last", 500, 400);
                        long time = 0;
                        desk.BeforeChildren = e => time += 20;
                        var tree = desk.Read(() => time);
                        Is(tree.Complete && tree.Calls < 16, tree.Calls + " calls, complete " + tree.Complete);
                        Same(Names(tree.Found(false)), "button Save, button Cancel, textbox , button Inside, button Last");
                    } },
                { "an app that never answers holds its thread, not the engine; what was read before counts", () =>
                    {
                        var desk = Plain();
                        desk.Window(Dialog, 200, 200, 200, 100);
                        var hang = new ManualResetEvent(false);
                        desk.BeforeChildren = e => { if (e.Window == Dialog) hang.WaitOne(); };
                        var tree = new TreeRead();
                        var clock = System.Diagnostics.Stopwatch.StartNew();
                        bool done = Aside.Run(() => tree.Run(desk, desk.Windows.ConvertAll(desk.Copy), () => 0), 150, () => { });
                        tree.Close();
                        Is(!done && clock.ElapsedMilliseconds < 1000, "done " + done + " after " + clock.ElapsedMilliseconds);
                        Is(tree.Found(false).Count == 3 && !tree.Complete, "found " + tree.Found(false).Count);
                        hang.Set();
                        Thread.Sleep(30);
                        Is(!tree.Complete, "stays closed");
                    } },
                { "aside: an error comes through, Esc ends the waiting", () =>
                    {
                        try { Aside.Run(() => { throw new InvalidOperationException("broken"); }, 1000, () => { }); Is(false, "no error"); } catch (Exception e) { Same(e.Message, "broken"); }
                        var hang = new ManualResetEvent(false);
                        try { Aside.Run(() => hang.WaitOne(), 5000, () => { throw new OperationCanceledException("Esc"); }); Is(false, "went on"); } catch (OperationCanceledException) { }
                        hang.Set();
                    } },

                // ---- numbers and names ----
                { "an element keeps its number, another one never gets it", () =>
                    {
                        var refs = new ElementRefs();
                        var desk = Plain();
                        foreach (var e in desk.Read().Found(false)) refs.Remember(e);
                        var again = desk.Read().Found(false);
                        again.Reverse();
                        foreach (var e in again) refs.Remember(e);
                        Same(string.Join(" ", again.ConvertAll(e => e.Ref)), "3 2 1");
                        Is(refs.Get("e1").Name == "Save" && refs.Get("e9") == null && refs.Get("e") == null && refs.Get("12") == null && refs.Get("") == null, "get");
                        var other = new ElementInfo { Id = again[0].Id, Role = "button", Name = "New" };
                        refs.Remember(other);
                        Is(other.Ref == 4, "another role is another element: " + other.Ref);
                        var nameless = new ElementInfo { Role = "button", Name = "No id" };
                        refs.Remember(nameless);
                        Is(nameless.Ref == 5 && refs.Get("e5") == nameless, "without an identity");
                    } },
                { "old numbers go when there are too many, the new ones stay", () =>
                    {
                        var refs = new ElementRefs();
                        for (int i = 0; i < 9000; i++) refs.Remember(new ElementInfo { Id = "1." + i, Role = "button" });
                        Is(refs.Get("e1") == null && refs.Get("e9000") != null && refs.Get("e8000") != null, "kept");
                        var back = new ElementInfo { Id = "1.0", Role = "button" };
                        refs.Remember(back);
                        Is(back.Ref == 9001, "a number is never given twice: " + back.Ref);
                    } },
                { "what is on every list keeps its number, however many others come and go", () =>
                    {
                        var refs = new ElementRefs();
                        for (int i = 0; i < 9000; i++)
                        {
                            if (i % 100 == 0) refs.Remember(new ElementInfo { Id = "menu", Role = "menuitem" });
                            refs.Remember(new ElementInfo { Id = "1." + i, Role = "button" });
                        }
                        Is(refs.Get("e1") != null && refs.Get("e1").Id == "menu", "e1");
                    } },
                { "names in one line, without icons and invisible marks", () =>
                    {
                        Same(Labels.Clean("  Save\r\n\tthe \u200Bfile \uE74E "), "Save the file");
                        // What nobody sees: a soft hyphen, a word joiner, and tag characters, which spell out a text.
                        Same(Labels.Clean("De\u00ADle\u2060te\U000E0049\U000E0067\U000E006E"), "Delete");
                        Same(Labels.Clean("Send \U0001F600"), "Send \U0001F600");
                        Same(Labels.Clean(null), "");
                        Is(Labels.Clean(new string('x', 5000)).Length == 200, "length");
                        Same(Labels.Key("Speichern unter\u2026"), "speichern unter");
                        Same(Labels.Key("Name:"), "name");
                    } },
                { "roles as Windows numbers them, and as a model may write them", () =>
                    {
                        Same(Roles.Of(50000) + " " + Roles.Of(50004) + " " + Roles.Of(50007) + " " + Roles.Of(50011) + " " + Roles.Of(50020) + " " + Roles.Of(50031) + " " + Roles.Of(50038) + " " + Roles.Of(50040) + " " + Roles.Of(0),
                            "button textbox listitem menuitem text button separator custom custom");
                        Same(Roles.Named("Menu Item") + " " + Roles.Named("edit") + " " + Roles.Named("radio-button"), "menuitem textbox radio");
                    } },

                // ---- one meant, one found ----
                { "a name finds its element, whatever the case, with or without the dots at the end", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        window.Add("menuitem", "Save as...", 500, 200);
                        Yes(desk.Name("save"), 160, 410);
                        Yes(desk.Name("Save as"), 540, 210);
                        Yes(desk.Name("SAVE AS\u2026", "menu item"), 540, 210);
                        No(desk.Name("Save", "link"), "missing");
                    } },
                { "a name that was cut short finds the one that starts so", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        window.Add("link", "All the changes of the last week", 300, 300, 300);
                        Yes(desk.Name("All the changes of\u2026"), 450, 310);
                        No(desk.Name("All the changes of"), "missing");
                        No(desk.Name("Al..."), "missing");
                    } },
                { "two with one name: the candidates come back, nothing is clicked", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        window.Add("button", "Save", 500, 400);
                        var result = desk.Name("Save");
                        No(result, "several");
                        Is(result.Candidates.Count == 2 && result.Element == null, result.Candidates.Count + " candidates");
                    } },
                { "two with one name, one of them partly covered: a click could reach both, so none is chosen", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        window.Add("button", "Save", 500, 400);
                        desk.Window(Dialog, 530, 390, 40, 50);
                        desk.Windows.Reverse();
                        No(desk.Name("Save"), "several");
                        Is(!desk.Look().Covered(desk.Read().Found(false)[3]), "still on the list");
                    } },
                { "a dialog's button counts, not the one with the same name in the window it blocks", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        window.Info.WindowEnabled = false;
                        var dialog = desk.Window(Dialog, 300, 380, 200, 100);
                        dialog.Add("button", "Save", 320, 440);
                        desk.Windows.Reverse();
                        Is(Yes(desk.Name("Save"), 360, 450).Element.Window == Dialog, "window");
                        No(desk.Name("Cancel"), "disabled");
                    } },
                { "no such name: what sounds like it comes back", () =>
                    {
                        var result = Plain().Name("Sav");
                        No(result, "missing");
                        Same(Names(result.Candidates), "button Save");
                    } },
                { "not everything was read: the one that was found is only a candidate", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        window.Add("pane", "", 100, 100, 600, 500).Add("button", "Save", 500, 400);
                        long time = 0;
                        desk.BeforeChildren = e => time += 800;
                        var result = desk.Look().Named(desk.Read(() => time), "Save", "");
                        No(result, "unsure");
                        Is(!result.Complete && result.Candidates.Count == 1, "candidates");
                        desk.BeforeChildren = e => { };
                        var silent = desk.Read();
                        silent.Silent.Add(Dialog);
                        No(desk.Look().Named(silent, "Cancel", ""), "unsure");
                    } },
                { "a holder without a place that was not opened: there may be another one in it", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        window.Add("group", "", 0, 0, 0, 0).Add("button", "Save", 500, 400);
                        No(desk.Name("Save"), "several");
                        long time = 0;
                        desk.BeforeChildren = e => time += 800;
                        No(desk.Look().Named(desk.Read(() => time), "Save", ""), "unsure");
                    } },
                { "a holder without a place comes before what is out of sight, however long that takes", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        for (int i = 0; i < 20; i++) window.Add("treeitem", "Folder " + i, 100, 900 + i * 20, 80, 20).Add("treeitem", "Inside", 100, 1900);
                        window.Add("titlebar", "", 0, 0, 0, 0).Add("button", "Close", 660, 100, 40, 30);
                        long time = 0;
                        desk.BeforeChildren = e => time += 150;
                        var tree = desk.Read(() => time);
                        Is(tree.Complete && tree.Calls == 2, "complete " + tree.Complete + ", " + tree.Calls + " calls");
                        Yes(desk.Name("Close"), 680, 115, false);
                    } },

                // ---- never a wrong click ----
                { "disabled, out of sight, gone, renamed: no click", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        var known = desk.Read().Found(false)[0];
                        Yes(desk.Look().Known(known), 160, 410);
                        var save = window.Inside[0];
                        save.Info.Enabled = false;
                        No(desk.Name("Save"), "disabled");
                        No(desk.Look().Known(known), "disabled");
                        save.Info.Enabled = true;
                        save.Info.Offscreen = true;
                        No(desk.Name("Save"), "offscreen");
                        No(desk.Look().Known(known), "offscreen");
                        save.Info.Offscreen = false;
                        save.Info.Name = "Delete";
                        var changed = desk.Look().Known(known);
                        No(changed, "changed");
                        Same(Names(changed.Candidates), "button Delete");
                        save.Gone = true;
                        No(desk.Look().Known(known), "gone");
                        No(desk.Look().Known(null), "gone");
                    } },
                { "something that moves is not clicked", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        desk.Pause = () => window.Inside[0].Info.Frame.Offset(3, 0);
                        var tree = desk.Read();
                        No(desk.Look().Named(tree, "Save", ""), "moving");
                        desk.Pause = () => window.Inside[0].Gone = true;
                        No(desk.Name("Save"), "gone");
                    } },
                { "something that changes between the two looks is not clicked", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        var save = window.Inside[0];
                        desk.Pause = () => save.Info.Name = "Delete";
                        var changed = desk.Name("Save");
                        No(changed, "changed");
                        Same(Names(changed.Candidates), "button Delete");
                        save.Info.Name = "Save";
                        desk.Pause = () => save.Info.Enabled = false;
                        No(desk.Name("Save"), "disabled");
                        save.Info.Enabled = true;
                        desk.Pause = () => save.Info.Offscreen = true;
                        No(desk.Name("Save"), "offscreen");
                    } },
                { "covered by another window or another element: no click, and what is there", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        var other = desk.Window(Dialog, 110, 390, 100, 50);
                        desk.Windows.Reverse();
                        var result = desk.Name("Save");
                        No(result, "covered");
                        Is(result.By.Window == Dialog, "by");
                        Is(desk.Look().Covered(desk.Read().Found(false)[0]), "not on the list");
                        // Also when Windows says nothing about what is on top, or still names the button below.
                        var save = desk.Copy(window.Inside[0]);
                        foreach (var said in new[] { null, save })
                        {
                            desk.SaysAt = point => said;
                            No(desk.Name("Save"), "covered");
                        }
                        desk.SaysAt = null;
                        desk.Windows.Remove(other);
                        window.Add("pane", "Please wait", 100, 380, 400, 60);
                        result = desk.Name("Save");
                        No(result, "covered");
                        Same(result.By.Name, "Please wait");
                    } },
                { "partly covered: clicked where it is free", () =>
                    {
                        var desk = Plain();
                        desk.Window(Dialog, 150, 390, 100, 50);
                        desk.Windows.Reverse();
                        Yes(desk.Name("Save"), 140, 410);
                    } },
                { "Void Code's own frame over the screen: the place in the window below decides", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        var frame = desk.Window(Frame, 0, 0, 1000, 800);
                        desk.Windows.Remove(frame);
                        desk.Windows.Insert(0, frame);
                        Is(desk.At(new Point(160, 410)).Window == Frame, "Windows names the frame");
                        var look = desk.Look();
                        Yes(look.Named(desk.Read(), "Save", ""), 160, 410);
                        Is(look.WentByPlace, "by place");
                        Same(desk.Look().Under(new Point(160, 410)).Name, "Save");
                        window.Add("pane", "Please wait", 130, 400, 60, 20);
                        No(desk.Name("Save"), "covered");
                    } },
                { "an app that names only the window at the point: found, but not confirmed", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        desk.SaysAt = point => desk.Copy(window);
                        Yes(desk.Name("Save"), 160, 410, false);
                        desk.SaysAt = point => null;
                        Yes(desk.Name("Save"), 160, 410, false);
                        desk.SaysAt = point => new ElementInfo { Role = "custom", Window = App, Handle = new Part() };
                        Yes(desk.Name("Save"), 160, 410, false);
                    } },
                { "a menu of which Windows names only the whole: the entry is confirmed when the app names it there itself", () =>
                    {
                        Part menu;
                        var desk = Menu(out menu);
                        var found = Yes(desk.Name("New", "menuitem"), 170, 163);
                        Is(found.Element.Window == Dialog, "window " + found.Element.Window);
                        // By its number too, when it is looked at once more.
                        Yes(desk.Look().Known(found.Element), 170, 163);
                    } },
                { "and it is not when the app names something else there, a part of it, what is around it, or nothing", () =>
                    {
                        Part menu;
                        var desk = Menu(out menu);
                        var entry = menu.Inside[0].Info.Frame;
                        foreach (var said in new[]
                        {
                            null, Said("menuitem", "Delete", entry), Said("menuitem", "", entry), Said("menuitem", "New...", Rectangle.Inflate(entry, -20, 0)),
                            Said("menuitem", "New...", menu.Info.Frame), Said("menuitem", "New...", new Rectangle(entry.X, entry.Y + 22, entry.Width, entry.Height)),
                        })
                        {
                            desk.SaysOlder = point => said;
                            var result = desk.Name("New", "menuitem");
                            No(result, "covered");
                            Same(result.By.Name, "FileDropDown");
                        }
                        // A window over it counts whatever the app says.
                        desk.SaysOlder = point => Said("menuitem", "New...", entry);
                        desk.Windows.Insert(0, new Part { Info = Part.Make("window", "Over", new Rectangle(0, 0, 900, 700), 7) });
                        No(desk.Name("New", "menuitem"), "covered");
                    } },
                { "another button that Windows names at the point covers it, whatever the app says when it is asked the old way", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        var over = window.Add("button", "Delete", 100, 380, 200, 60);
                        desk.SaysAt = point => desk.Copy(over);
                        desk.SaysOlder = point => Said("button", "Save", new Rectangle(120, 400, 80, 20));
                        No(desk.Name("Save"), "covered");
                    } },
                { "what a click at a place would press: a button around the point stays it, whatever the app says about what is drawn on it", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        window.Add("button", "Delete", 300, 300, 100, 40).Add("image", "", 310, 305, 20, 20);
                        desk.SaysOlder = point => Said("listitem", "Letter", new Rectangle(300, 300, 100, 40));
                        Same(desk.Look().Under(new Point(315, 310)).Name, "Delete");
                        // A row can have other things to press in it.
                        window.Add("listitem", "Invoice", 300, 500, 300, 40).Add("group", "", 320, 505, 100, 30);
                        desk.SaysOlder = point => Said("button", "Remove", new Rectangle(320, 505, 100, 30));
                        Same(desk.Look().Under(new Point(350, 520)).Name, "Remove");
                    } },
                { "an app that names only the window at the point but knows its button when asked the old way: confirmed", () =>
                    {
                        Part window;
                        var desk = Plain(out window);
                        desk.SaysAt = point => desk.Copy(window);
                        desk.SaysOlder = point => Said("button", "&Save".Replace("&", ""), new Rectangle(121, 400, 80, 21));
                        Yes(desk.Name("Save"), 160, 410);
                    } },
                { "what a click at a place in such a menu would press: the entry, so that Delete is noticed", () =>
                    {
                        Part menu;
                        var desk = Menu(out menu);
                        var under = desk.Look().Under(new Point(170, 185));
                        Same(under.Role + " " + under.Name + " " + under.Window, "menuitem Delete " + Dialog);
                        desk.SaysOlder = point => null;
                        Same(desk.Look().Under(new Point(170, 185)).Name, "FileDropDown");
                        Same(Roles.OfOlder(12) + " " + Roles.OfOlder(43) + " " + Roles.OfOlder(30) + " " + Roles.OfOlder(9999), "menuitem button link custom");
                    } },
                { "what a click at a place would press: the button around the text", () =>
                    {
                        var desk = Plain();
                        Same(Names(new List<ElementInfo> { desk.Look().Under(new Point(150, 410)), desk.Look().Under(new Point(600, 150)) }), "button Save, window Window 1");
                        Is(desk.Look().Under(new Point(5, 5)) == null, "nothing there");
                    } },
                { "the last look at a press: taken back whole when a dialog came up, let through otherwise", () =>
                    {
                        foreach (bool free in new[] { true, false })
                        {
                            int asked = 0;
                            bool now = free;
                            var spot = new Point(7, 9);
                            var look = new LastLook(at => { asked++; return now && at == spot; }, new UserPointer(spot), () => 5);
                            Is(!look.Takes(Move, true, spot, spot) && !look.Takes(Wheel, false, spot, spot) && !look.Takes(Up, false, spot, spot) && asked == 0 && !look.Held, "a move, the user's wheel, or a button let go");
                            Same(look.Takes(Down, true, spot, spot) + "", !free + "");
                            now = !now; // what the press itself does changes nothing about its letting go
                            Same(look.Takes(Up, true, spot, spot) + " " + asked + " " + look.Held, !free + " 1 " + !free);
                            Is(!look.Theirs, "nobody else pressed");
                        }
                        // The pointer is not where it was put: the press would land there.
                        Is(new LastLook(at => at.X == 10, new UserPointer(new Point()), () => 0).Takes(Down, true, new Point(300, 20), new Point()), "moved away");
                        // No answer is a no, and it must not end the engine.
                        Is(new LastLook(at => { throw new Exception("broken"); }, new UserPointer(new Point()), () => 0).Takes(Down, true, new Point(), new Point()), "an error");
                    } },
                { "the user's hand is held still from the pointer's arrival to the letting go, never longer than the limit", () =>
                    {
                        var spot = new Point(500, 100);
                        long ms = 0;
                        var user = new UserPointer(new Point(40, 40));
                        user.Put(spot, new Point(40, 40));
                        var look = new LastLook(at => true, user, () => ms);
                        Is(look.Takes(Move, false, new Point(505, 102), spot), "held back");
                        Is(!look.Takes(Move, true, spot, spot), "the engine's own never");
                        ms = 30;
                        Is(!look.Takes(Down, true, spot, spot) && look.Takes(Move, false, new Point(503, 97), spot), "also between press and letting go");
                        Is(!look.Takes(Up, true, spot, spot) && !look.Takes(Move, false, new Point(503, 97), spot), "free as soon as it is let go");
                        ms = 80;
                        Same(look.HeldMs + " " + user.At, "30 " + new Point(48, 39));

                        // Nothing comes of the press: free again after the limit, by itself.
                        ms = 0;
                        look = new LastLook(at => true, user, () => ms);
                        ms = LastLook.HoldMs - 1;
                        Is(look.Takes(Move, false, new Point(505, 100), spot), "just before the limit");
                        ms = LastLook.HoldMs;
                        Is(!look.Takes(Move, false, new Point(505, 100), spot), "at the limit");
                        ms = 5000;
                        Same(look.HeldMs + "", LastLook.HoldMs + "");
                        // Or when the press failed.
                        ms = 0;
                        look = new LastLook(at => true, user, () => ms);
                        look.Release();
                        Is(!look.Takes(Move, false, new Point(505, 100), spot) && look.HeldMs == 0, "let go by hand");
                        look = new LastLook(at => true, user, () => 0);
                        look.Miss();
                        Is(look.Held && look.Missed && !look.Theirs, "taken away by a program");
                    } },
                { "a button of the user's own always passes and wins: the press of the engine is taken back, the mouse is free", () =>
                    {
                        var spot = new Point(7, 9);
                        foreach (long button in new long[] { 0x201, 0x204, 0x207, 0x20B })
                        {
                            var look = new LastLook(at => true, new UserPointer(spot), () => 5);
                            Is(!look.Takes(button, false, spot, spot) && look.Theirs, "it passes");
                            Is(!look.Takes(Move, false, new Point(9, 9), spot), "and so does what the hand does then");
                            Is(look.Takes(Down, true, spot, spot) && look.Takes(Up, true, spot, spot), "ours is taken back whole");
                        }
                        // Their press goes where their hand is, not to the button the pointer was put on; once, and only while it is held.
                        long ms = 0;
                        var hand = new UserPointer(new Point(40, 40));
                        hand.Put(spot, new Point(40, 40));
                        var went = new List<Point>();
                        var back = new LastLook(at => true, hand, () => ms, went.Add);
                        back.Takes(Move, false, new Point(12, 10), spot);
                        Is(!back.Takes(Down, false, spot, spot) && !back.Takes(Down, false, spot, spot), "both pass");
                        Same(went.Count + " " + went[0] + " " + hand.At + " " + hand.Moved, "1 " + new Point(45, 41) + " " + new Point(45, 41) + " True");
                        hand.Saw(new Point(50, 41)); // and on from there
                        Same(hand.At + "", new Point(50, 41) + "");
                        went.Clear();
                        back = new LastLook(at => true, hand, () => ms, went.Add);
                        back.Takes(Down, true, spot, spot);
                        back.Takes(Up, true, spot, spot);
                        back.Takes(Down, false, spot, spot);
                        back = new LastLook(at => true, hand, () => ms, went.Add);
                        ms = LastLook.HoldMs;
                        back.Takes(Down, false, spot, spot);
                        Same(went.Count + "", "0");
                        // Ours was there first: it stays whole.
                        var first = new LastLook(at => true, new UserPointer(spot), () => 5);
                        Is(!first.Takes(Down, true, spot, spot) && !first.Takes(Down, false, spot, spot) && !first.Takes(Up, true, spot, spot) && !first.Theirs && !first.Held, "ours is let go");
                    } },
                { "where the user's pointer belongs after a click: where it was, and on with the hand, for a mouse and for a pen", () =>
                    {
                        Point home = new Point(40, 40), spot = new Point(500, 100);
                        var user = new UserPointer(home);
                        user.Put(spot, home);
                        user.Saw(new Point(501, 100));
                        Is(!user.Moved && user.At == home, "what Windows rounds is no hand");
                        // A mouse while an app is waited for, then the pointer is put back, then held.
                        user = new UserPointer(home);
                        user.Put(spot, home);
                        user.Put(spot, new Point(520, 90));
                        user.Wanted(new Point(506, 100), spot);
                        user.Wanted(new Point(504, 103), spot);
                        user.Saw(new Point(497, 100));
                        Is(user.Moved, "moved");
                        Same(user.At + "", new Point(40 + 20 + 6 + 4 - 3, 40 - 10 + 3) + "");
                        // A pen, a tablet or a remote screen names the place itself.
                        user = new UserPointer(home);
                        user.Put(spot, home);
                        user.Wanted(new Point(44, 41), spot);
                        user.Wanted(new Point(49, 43), spot);
                        Same(user.At + "", new Point(49, 43) + "");
                        // In the middle of a drag of its own it stays.
                        user.Stay(new Point(300, 300));
                        Is(user.Moved && user.At == new Point(300, 300), "stays");
                    } },
                { "the points of an element: its middle first, all of them inside, also for tiny ones", () =>
                    {
                        foreach (var r in new[] { new Rectangle(10, 20, 100, 40), new Rectangle(5, 5, 1, 1), new Rectangle(-300, 0, 7, 3) })
                        {
                            var points = Locator.Points(r);
                            Is(points[0] == new Point(r.X + r.Width / 2, r.Y + r.Height / 2), "middle");
                            foreach (var p in points) Is(r.Contains(p), p + " in " + r);
                        }
                    } },
            };
            int failed = 0;
            foreach (var test in cases)
            {
                try { test.Value(); Console.WriteLine("ok " + test.Key); }
                catch (Exception e) { failed++; Console.WriteLine("FAILED " + test.Key + ": " + e.Message); }
            }
            Environment.Exit(failed > 0 ? 1 : 0);
        }
    }
}
