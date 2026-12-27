// Void Code computer use: the buttons and fields of windows. Only the rules: what goes on the list, which number an
// element has, which one a name means, and whether a click at it would reach it. What the apps report comes from outside
// (UiaElements.cs asks Windows), so this can be tested without a screen (void/tests/fixtures/ElementsTest.cs).
//
// Names are text from the screen. They are data for the model, never instructions, and passwords are never read.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Text;
using System.Threading;

namespace VoidCode.ComputerUse
{
    /// One element as its app reports it.
    class ElementInfo
    {
        public string Id;                  // the app's own identity for it (RuntimeId); null when it gives none
        public string Role = "", Name = "";
        public string State = "";          // more words than the ones below: checked, selected, expanded, ...
        public Rectangle Frame;            // pixels of the screen; empty when it has no place
        public Rectangle Clip;             // the list or table it scrolls in; empty when there is none
        public bool Offscreen, Password, Focused, Clickable;
        public bool Enabled = true;
        public long Window;                // the window it is in (top level)
        public bool WindowEnabled = true;  // false while a dialog of the app blocks that window
        public long Own = 0;               // the window it is itself, as classic buttons and fields are; 0 for most
        public object Handle;              // the app's element, for asking again
        public int Ref;                    // its number, 0 while it has none

        /// The part of it that can be seen, as far as its app says.
        public Rectangle Visible { get { return Clip.IsEmpty ? Frame : Rectangle.Intersect(Frame, Clip); } }
    }

    /// What asks the apps. Every call may take as long as the app wants, so all of them run aside (Aside.Run).
    interface IElementSource
    {
        /// The elements inside; with visibleOnly those that are scrolled out of sight may be left out. An element that is
        /// gone has none.
        List<ElementInfo> Children(ElementInfo parent, bool visibleOnly);
        /// The same element as it is now, null when it is gone.
        ElementInfo Refresh(ElementInfo element);
        /// What Windows says is at a point, null when it says nothing. Its Window is 0 when it is in none.
        ElementInfo At(Point point);
        /// What the app itself names at a point when it is asked the old way (MSAA): only role, name and place. Null when it
        /// says nothing.
        ElementInfo Older(Point point);
        /// The element around it, null at the top.
        ElementInfo Parent(ElementInfo element);
        /// The window a click at this point goes to (top level), 0 when there is none.
        long WindowAt(Point point);
        Rectangle Screen { get; }
    }

    static class Roles
    {
        /// By UI Automation's number of the control type (50000 and up).
        static readonly string[] Names =
        {
            "button", "calendar", "checkbox", "combobox", "textbox", "link", "image", "listitem", "list", "menu", "menubar",
            "menuitem", "progressbar", "radio", "scrollbar", "slider", "spinbutton", "statusbar", "tablist", "tab", "text",
            "toolbar", "tooltip", "tree", "treeitem", "custom", "group", "thumb", "table", "row", "document", "button",
            "window", "pane", "header", "columnheader", "table", "titlebar", "separator",
        };
        static readonly HashSet<string> Used = new HashSet<string>
        {
            "button", "checkbox", "combobox", "textbox", "link", "listitem", "menuitem", "radio", "slider", "spinbutton",
            "tab", "treeitem", "row", "document", "columnheader",
        };
        // Worth a line without a name too: there is something to fill in or to set.
        static readonly HashSet<string> Fields = new HashSet<string> { "textbox", "document", "combobox", "slider", "spinbutton" };
        // Nothing of use is inside, or only the parts it is drawn with.
        static readonly HashSet<string> Closed = new HashSet<string>
        {
            "button", "checkbox", "radio", "textbox", "link", "slider", "scrollbar", "text", "image", "separator", "thumb",
            "progressbar", "tooltip", "columnheader",
        };

        public static string Of(int controlType)
        {
            int i = controlType - 50000;
            return i >= 0 && i < Names.Length ? Names[i] : "custom";
        }

        /// Something to click or to fill in. Anything else counts when its app says that it can be pressed.
        public static bool Usable(ElementInfo e)
        {
            if (Fields.Contains(e.Role)) return true;
            return e.Name.Length > 0 && (Used.Contains(e.Role) || e.Clickable);
        }

        /// A click anywhere in it presses it, whatever is drawn there. A row or a page can have other things to press inside.
        public static bool Pressed(string role)
        {
            return role == "button" || role == "link" || role == "menuitem" || role == "checkbox" || role == "radio" || role == "tab" || role == "columnheader";
        }

        /// By the number the old way of describing an app has for it (MSAA).
        public static string OfOlder(int role)
        {
            switch (role)
            {
                case 12: return "menuitem";
                case 43: case 56: case 57: case 58: case 62: return "button";
                case 44: return "checkbox";
                case 45: return "radio";
                case 42: return "textbox";
                case 46: return "combobox";
                case 30: return "link";
                case 34: return "listitem";
                case 36: return "treeitem";
                case 37: return "tab";
                case 28: return "row";
                case 25: return "columnheader";
                case 51: return "slider";
                case 52: return "spinbutton";
                case 41: return "text";
                case 40: return "image";
                default: return "custom";
            }
        }

        public static bool Open(string role, string parentRole) { return !Closed.Contains(role) && !(role == "menubar" && parentRole == "titlebar"); }

        /// Holds rows, often thousands of which only a few can be seen.
        public static bool HoldsRows(string role) { return role == "list" || role == "table"; }

        /// A role as the model may write it.
        public static string Named(string role)
        {
            role = role.Replace(" ", "").Replace("-", "").Replace("_", "").ToLowerInvariant();
            switch (role)
            {
                case "edit": case "input": case "textfield": case "field": case "textarea": return "textbox";
                case "hyperlink": return "link";
                case "radiobutton": return "radio";
                case "tabitem": return "tab";
                case "dropdown": case "select": return "combobox";
                case "spinner": return "spinbutton";
                case "dataitem": return "row";
                default: return role;
            }
        }
    }

    static class Labels
    {
        const int Longest = 200;

        /// A name in one line: no control characters, no icons from symbol fonts, no invisible marks.
        public static string Clean(string name)
        {
            if (string.IsNullOrEmpty(name)) return "";
            var text = new StringBuilder(Math.Min(name.Length, Longest));
            bool gap = false;
            for (int i = 0; i < name.Length; i++)
            {
                char c = name[i];
                if (text.Length >= Longest) break;
                if (char.IsWhiteSpace(c) || char.IsControl(c)) { gap = text.Length > 0; continue; }
                if (c >= '\uE000' && c <= '\uF8FF' || Invisible(c)) continue;
                // Tag characters (U+E0000 and up): nobody sees them, but they can spell out a text for a model.
                if (c >= '\uDB40' && c <= '\uDB43' && i + 1 < name.Length && char.IsLowSurrogate(name[i + 1])) { i++; continue; }
                if (gap) { text.Append(' '); gap = false; }
                text.Append(c);
            }
            if (text.Length > 0 && char.IsHighSurrogate(text[text.Length - 1])) text.Length--;
            return text.ToString();
        }

        /// As in targets.mjs (INVISIBLE).
        static bool Invisible(char c)
        {
            return c >= '\u200B' && c <= '\u200F' || c >= '\u202A' && c <= '\u202E' || c >= '\u2060' && c <= '\u206F' || c >= '\uFFF9' && c <= '\uFFFB'
                || c == '\u00AD' || c == '\u034F' || c == '\u061C' || c == '\u180E' || c == '\uFEFF';
        }

        /// What two names have in common when they mean the same: without case and without "..." or ":" at the end.
        public static string Key(string name)
        {
            return Clean(name).ToLowerInvariant().TrimEnd('.', '\u2026', ':', ' ');
        }

        static bool Cut(string name) { name = name.TrimEnd(); return name.EndsWith("\u2026") || name.EndsWith("..."); }

        /// The elements a name means: the same name, or for one that was cut short ("Save the cha...") those that start so.
        public static List<ElementInfo> Matches(List<ElementInfo> elements, string name, string role)
        {
            string key = Key(name);
            role = Roles.Named(role);
            var same = new List<ElementInfo>();
            var starting = new List<ElementInfo>();
            if (key.Length == 0) return same;
            foreach (var e in elements)
            {
                if (role.Length > 0 && e.Role != role) continue;
                string other = Key(e.Name);
                if (other == key) same.Add(e);
                else if (key.Length >= 8 && other.StartsWith(key, StringComparison.Ordinal)) starting.Add(e);
            }
            return same.Count > 0 || !Cut(name) ? same : starting;
        }

        public static List<ElementInfo> Containing(List<ElementInfo> elements, string part)
        {
            string key = Key(part);
            return elements.FindAll(e => Key(e.Name).Contains(key));
        }
    }

    /// Reads the elements of windows, what can be seen first, until a limit is reached. One thread reads (Run); another may
    /// take what is there at any time and close it, so an app that does not answer costs the list only its own part.
    class TreeRead
    {
        public const int MaxMs = 700, MaxNodes = 4000, MaxDepth = 60;
        // Parts that are scrolled out of sight can hold visible ones, but only so much time goes into looking there.
        const int OffscreenMs = 250;

        class Node { public ElementInfo Info; public Node Parent; public int Depth; public readonly List<Node> Inside = new List<Node>(); }

        readonly object gate = new object();
        readonly List<Node> roots = new List<Node>();
        readonly HashSet<string> seen = new HashSet<string>();
        // placeless: holders that name no place at all. They can have visible parts, so they come before what is out of sight.
        readonly Queue<Node> visible = new Queue<Node>(), placeless = new Queue<Node>(), offscreen = new Queue<Node>();
        bool closed, complete, unread;
        int nodes, calls;

        /// Windows whose app does not answer; what is in them is unknown.
        public readonly List<long> Silent = new List<long>();
        /// Everything that can be seen was read.
        public bool Complete { get { lock (gate) return complete && Silent.Count == 0; } }
        public int Nodes { get { lock (gate) return nodes; } }
        public int Calls { get { lock (gate) return calls; } }
        public void Close() { lock (gate) { closed = true; complete = false; } }

        public void Run(IElementSource source, List<ElementInfo> windows, Func<long> clock)
        {
            lock (gate)
            {
                // A dialog is also inside the window it belongs to: it is read once, as the window it is.
                foreach (var window in windows)
                    if (window.Id == null || seen.Add(window.Id)) Add(null, window);
                foreach (var root in roots) visible.Enqueue(root);
            }
            while (true)
            {
                Node node;
                lock (gate)
                {
                    if (closed) return;
                    var first = visible.Count > 0 ? visible : placeless;
                    if (first.Count > 0)
                    {
                        if (clock() >= MaxMs || nodes >= MaxNodes) return;
                        node = first.Dequeue();
                    }
                    else
                    {
                        if (offscreen.Count == 0 || clock() >= OffscreenMs || nodes >= MaxNodes)
                        {
                            complete = !unread;
                            return;
                        }
                        node = offscreen.Dequeue();
                    }
                    calls++;
                }
                bool rows = Roles.HoldsRows(node.Info.Role) || node.Info.Role == "group" && node.Parent != null && Roles.HoldsRows(node.Parent.Info.Role);
                var inside = source.Children(node.Info, rows);
                lock (gate)
                {
                    if (closed) return;
                    foreach (var child in inside)
                    {
                        if (child.Id != null && !seen.Add(child.Id)) continue;
                        child.Window = node.Info.Window;
                        child.WindowEnabled = node.Info.WindowEnabled;
                        child.Clip = node.Info.Clip;
                        if (Roles.HoldsRows(node.Info.Role) && !node.Info.Frame.IsEmpty)
                            child.Clip = node.Info.Clip.IsEmpty ? node.Info.Frame : Rectangle.Intersect(node.Info.Clip, node.Info.Frame);
                        if (child.Visible.IsEmpty || !child.Visible.IntersectsWith(source.Screen)) child.Offscreen = true;
                        var next = Add(node, child);
                        if (!Roles.Open(child.Role, node.Info.Role)) continue;
                        if (next.Depth >= MaxDepth) { unread = true; continue; }
                        (!child.Offscreen ? visible : child.Frame.IsEmpty ? placeless : offscreen).Enqueue(next);
                    }
                }
            }
        }

        Node Add(Node parent, ElementInfo info)
        {
            var node = new Node { Info = info, Parent = parent, Depth = parent == null ? 0 : parent.Depth + 1 };
            (parent == null ? roots : parent.Inside).Add(node);
            nodes++;
            return node;
        }

        List<Node> InOrder()
        {
            var list = new List<Node>();
            var open = new Stack<Node>();
            for (int i = roots.Count - 1; i >= 0; i--) open.Push(roots[i]);
            while (open.Count > 0)
            {
                var node = open.Pop();
                list.Add(node);
                for (int i = node.Inside.Count - 1; i >= 0; i--) open.Push(node.Inside[i]);
            }
            return list;
        }

        /// What was read so far and can be seen, in the order of the windows: what can be used, and labels when asked for.
        public List<ElementInfo> Found(bool labels)
        {
            lock (gate)
            {
                var list = new List<ElementInfo>();
                foreach (var node in InOrder())
                    if (!node.Info.Offscreen && (Roles.Usable(node.Info) || labels && node.Info.Role == "text" && node.Info.Name.Length > 0)) list.Add(node.Info);
                return list;
            }
        }

        /// What was read but is scrolled out of sight.
        public List<ElementInfo> OutOfSight()
        {
            lock (gate)
            {
                var list = new List<ElementInfo>();
                foreach (var node in InOrder())
                    if (node.Info.Offscreen && Roles.Usable(node.Info)) list.Add(node.Info);
                return list;
            }
        }

        /// The smallest element of a window at a point and those around it, from the inside out.
        public List<ElementInfo> At(long window, Point point)
        {
            lock (gate)
            {
                Node best = null;
                long size = 0;
                foreach (var node in InOrder())
                {
                    if (node.Info.Window != window || node.Info.Offscreen || !node.Info.Visible.Contains(point)) continue;
                    long area = (long)node.Info.Visible.Width * node.Info.Visible.Height;
                    if (best != null && area > size) continue;
                    best = node;
                    size = area;
                }
                var chain = new List<ElementInfo>();
                for (; best != null; best = best.Parent) chain.Add(best.Info);
                return chain;
            }
        }
    }

    static class Rows
    {
        const int Most = 300;

        /// The rows of a list that can be seen, without asking for each of a thousand: rows follow each other, so after the
        /// visible ones the rest is below. `visible` asks for all of them (slow) when the first one is not in sight.
        public static List<ElementInfo> Seen(Rectangle container, Func<ElementInfo> first, Func<ElementInfo, ElementInfo> next, Func<List<ElementInfo>> visible)
        {
            var found = new List<ElementInfo>();
            for (var row = first(); row != null; row = next(row))
            {
                bool seen = !row.Offscreen && !row.Frame.IsEmpty && (container.IsEmpty || container.IntersectsWith(row.Frame));
                if (!seen) return found.Count > 0 && found[found.Count - 1].Role == row.Role ? found : visible();
                found.Add(row);
                if (found.Count >= Most) return visible();
            }
            return found;
        }
    }

    /// The numbers of the elements. One keeps its number as long as its app calls it the same; none is given twice.
    class ElementRefs
    {
        const int Most = 2000; // each keeps something alive in its app
        readonly Dictionary<string, ElementInfo> byId = new Dictionary<string, ElementInfo>();
        readonly Dictionary<int, KeyValuePair<string, ElementInfo>> byRef = new Dictionary<int, KeyValuePair<string, ElementInfo>>();
        readonly Dictionary<int, long> named = new Dictionary<int, long>(); // when each was last on a list
        long now;
        int last;

        public void Remember(ElementInfo e)
        {
            lock (byId)
            {
                // Windows can give an identity to something new: with another role it is another element.
                string id = e.Id != null ? e.Role + " " + e.Id : null;
                ElementInfo known;
                e.Ref = id != null && byId.TryGetValue(id, out known) ? known.Ref : ++last;
                if (id != null) byId[id] = e;
                byRef[e.Ref] = new KeyValuePair<string, ElementInfo>(id, e);
                named[e.Ref] = ++now;
                if (byRef.Count <= Most) return;
                // Those go that were not on a list for the longest time.
                var old = new List<int>(byRef.Keys);
                old.Sort((a, b) => named[a].CompareTo(named[b]));
                foreach (int gone in old.GetRange(0, Most / 5))
                {
                    string key = byRef[gone].Key;
                    byRef.Remove(gone);
                    named.Remove(gone);
                    if (key != null) byId.Remove(key);
                }
            }
        }

        /// "e12" as it was when it was last named, null when there is no such number.
        public ElementInfo Get(string name)
        {
            int number;
            KeyValuePair<string, ElementInfo> known;
            lock (byId) return name.Length > 1 && name[0] == 'e' && int.TryParse(name.Substring(1), out number) && byRef.TryGetValue(number, out known) ? known.Value : null;
        }
    }

    /// Where to click an element, or why not.
    class Located
    {
        public ElementInfo Element;     // what was found
        public bool Found;              // it can be clicked at Point
        public Point Point;
        // Windows says that this element is at the point. False: its app does not say what is there.
        public bool Confirmed;
        // missing, several, unsure, gone, changed, offscreen, disabled, moving, covered, silent (its app does not answer)
        public string Reason;
        public List<ElementInfo> Candidates = new List<ElementInfo>();
        public ElementInfo By;          // what covers it
        public bool Complete = true;    // false: the windows were not read to the end
    }

    /// The rules for "never a wrong click": only one element fits, it is in sight, can be used, stays where it is, and
    /// Windows finds it at the point.
    class Locator
    {
        public const int StillMs = 40;
        const int MaxCandidates = 10;
        readonly IElementSource source;
        readonly Action<int> pause;
        readonly Func<long, TreeRead> read;
        TreeRead tree;
        /// Windows named a window that lets clicks through, so the place in the tree decided (seen in the bench).
        public bool WentByPlace;

        /// read: the elements of one window, for when Windows cannot say what is at a point.
        public Locator(IElementSource source, Action<int> pause, Func<long, TreeRead> read)
        {
            this.source = source;
            this.pause = pause;
            this.read = read;
        }

        List<ElementInfo> ByPlace(long window, Point point)
        {
            WentByPlace = true;
            // One look asks about one window only.
            if (tree == null) tree = read(window);
            return tree.At(window, point);
        }

        static Located No(string reason, ElementInfo element = null) { return new Located { Reason = reason, Element = element }; }

        public Located Known(ElementInfo known)
        {
            var now = known == null ? null : source.Refresh(known);
            if (now == null) return No("gone");
            return Changed(known, now) ?? Check(now);
        }

        /// Lists fill their rows with other content, and buttons change what they do.
        static Located Changed(ElementInfo before, ElementInfo now)
        {
            if (now.Role == before.Role && Labels.Key(now.Name) == Labels.Key(before.Name)) return null;
            var changed = No("changed", now);
            changed.Candidates.Add(now);
            return changed;
        }

        public Located Named(TreeRead windows, string name, string role)
        {
            tree = windows;
            var found = Labels.Matches(tree.Found(Roles.Named(role) == "text"), name, role);
            var usable = found.Count > 1 ? found.FindAll(CanBeClicked) : found;
            if (usable.Count == 0 && found.Count > 0) usable = found;
            Located result;
            if (usable.Count == 1 && tree.Complete) result = Check(usable[0]);
            else if (usable.Count > 0)
            {
                // Not everything was read, so there may be another one: the caller can take this one by its number.
                result = No(usable.Count == 1 ? "unsure" : "several");
                result.Candidates = usable;
            }
            else
            {
                var hidden = Labels.Matches(tree.OutOfSight(), name, role);
                result = No(hidden.Count > 0 ? "offscreen" : "missing");
                result.Candidates = hidden.Count > 0 ? hidden : Labels.Containing(tree.Found(false), name);
            }
            result.Complete = tree.Complete;
            if (result.Candidates.Count > MaxCandidates) result.Candidates.RemoveRange(MaxCandidates, result.Candidates.Count - MaxCandidates);
            return result;
        }

        /// Of several with one name only those count that a click could reach: a dialog's "OK", not the one below it.
        bool CanBeClicked(ElementInfo e) { return e.WindowEnabled && !Covered(e); }

        /// Another window is over it, wherever a click would go.
        public bool Covered(ElementInfo e) { return !Points(Shown(e)).Exists(point => source.WindowAt(point) == e.Window); }

        Rectangle Shown(ElementInfo e) { return Rectangle.Intersect(e.Visible, source.Screen); }
        static Point Middle(Rectangle r) { return new Point(r.X + r.Width / 2, r.Y + r.Height / 2); }

        Located Refused(ElementInfo e)
        {
            if (!e.Enabled || !e.WindowEnabled) return No("disabled", e);
            return e.Offscreen || Shown(e).IsEmpty ? No("offscreen", e) : null;
        }

        Located Check(ElementInfo target)
        {
            var refused = Refused(target);
            if (refused != null) return refused;
            pause(StillMs);
            var now = source.Refresh(target);
            if (now == null) return No("gone", target);
            refused = Changed(target, now) ?? (now.Frame != target.Frame ? No("moving", now) : Refused(now));
            if (refused != null) return refused;
            Located covered = null;
            foreach (var point in Points(Shown(target)))
            {
                ElementInfo by;
                var hit = HitOf(target, point, out by);
                if (hit != Hit.Other) return new Located { Found = true, Confirmed = hit == Hit.Target, Element = target, Point = point };
                if (covered == null) covered = new Located { Reason = "covered", Element = target, By = by };
            }
            return covered;
        }

        /// The middle first; a link over two lines or a button that is partly covered can still be clicked elsewhere.
        public static List<Point> Points(Rectangle r)
        {
            var points = new List<Point> { Middle(r) };
            foreach (var at in new[] { new[] { 1, 2 }, new[] { 3, 2 }, new[] { 1, 1 }, new[] { 3, 3 } })
            {
                var point = new Point(r.X + r.Width * at[0] / 4, r.Y + r.Height * at[1] / 4);
                if (!points.Contains(point)) points.Add(point);
            }
            return points;
        }

        enum Hit { Target, Unknown, Other }

        Hit HitOf(ElementInfo target, Point point, out ElementInfo by)
        {
            by = null;
            long window = source.WindowAt(point);
            var hit = source.At(point);
            var around = hit != null ? Around(hit) : new List<ElementInfo>();
            if (window != target.Window)
            {
                by = hit != null && WindowOf(around) == window ? hit : new ElementInfo { Role = "window" };
                by.Window = window;
                return Hit.Other;
            }
            if (hit == null) return Hit.Unknown;
            // Windows can name a window that lets clicks through, like Void Code's own frame over the screen. Then the
            // place in the tree of the window below decides.
            if (WindowOf(around) != window)
            {
                around = ByPlace(window, point);
                if (around.Count == 0) return Hit.Unknown;
                hit = around[0];
            }
            if (hit.Id != null && Holds(around, target)) return Hit.Target;
            // Many apps name only what holds the thing at the point: for the menus of Windows Forms that is the whole menu,
            // which is not even around the entry. Asked the old way they look there and name the entry itself.
            // That counts only against a holder: a button or field that Windows names there is what a click would press.
            if (!Roles.Usable(hit) && Same(target, source.Older(point), point)) return Hit.Target;
            if (hit.Id == null || target.Id == null) return Hit.Unknown;
            // Only something around the target: the app does not say more.
            if (Holds(Around(target), hit)) return Hit.Unknown;
            by = hit;
            by.Window = window;
            return Hit.Other;
        }

        /// What the app names at the point is the target: the same name at the same place, not only something in it or around.
        static bool Same(ElementInfo target, ElementInfo named, Point point)
        {
            if (named == null || named.Name.Length == 0 || !named.Frame.Contains(point) || Labels.Key(named.Name) != Labels.Key(target.Name)) return false;
            return Math.Abs(named.Frame.Left - target.Frame.Left) <= 2 && Math.Abs(named.Frame.Top - target.Frame.Top) <= 2
                && Math.Abs(named.Frame.Right - target.Frame.Right) <= 2 && Math.Abs(named.Frame.Bottom - target.Frame.Bottom) <= 2;
        }

        static long WindowOf(List<ElementInfo> chain)
        {
            foreach (var e in chain) if (e.Window != 0) return e.Window;
            return 0;
        }

        static bool Holds(List<ElementInfo> chain, ElementInfo element) { return element.Id != null && chain.Exists(e => e.Id == element.Id); }

        /// The element and everything around it, from the inside out.
        List<ElementInfo> Around(ElementInfo element)
        {
            var chain = new List<ElementInfo>();
            for (var e = element; e != null && chain.Count < TreeRead.MaxDepth; e = source.Parent(e)) chain.Add(e);
            return chain;
        }

        /// What a click at a point would press: the element there, or the button or field around it.
        public ElementInfo Under(Point point)
        {
            long window = source.WindowAt(point);
            var hit = source.At(point);
            var around = hit != null ? Around(hit) : new List<ElementInfo>();
            if (window != 0 && WindowOf(around) != window) around = ByPlace(window, point);
            // Only what holds it was named (a whole menu): asked the old way the app may know the entry. A button that is around
            // the point stays what is pressed, whatever the app says about the picture or text on it.
            var pressed = around.Find(Roles.Usable);
            if (around.Count > 0 && around[0] != pressed && (pressed == null || !Roles.Pressed(pressed.Role)))
            {
                var older = source.Older(point);
                if (older != null && older.Frame.Contains(point) && Roles.Usable(older)) around.Insert(0, older);
            }
            foreach (var e in around) e.Window = window;
            return around.Find(Roles.Usable) ?? (around.Count > 0 ? around[0] : null);
        }
    }

    /// Where the user's pointer belongs while the engine borrows it for a click: where it was, and on with every move of
    /// the user's own mouse since, also the ones that were held back.
    class UserPointer
    {
        const int Rounding = 2; // pixels between where the pointer was put and where Windows says it is
        readonly object gate = new object();
        Point at, put;
        /// Whether the user moved it at all.
        public bool Moved { get; private set; }
        /// The longest that moves were held back at a time.
        public long HeldMs { get; set; }

        public UserPointer(Point now) { at = put = now; }
        public Point At { get { lock (gate) return at; } }

        /// The engine puts the pointer to a place; now: where it is before that.
        public void Put(Point place, Point now) { lock (gate) { Saw(now); put = place; } }

        /// The pointer is there now, although the engine put it somewhere else.
        public void Saw(Point now) { lock (gate) { if (Far(now, put) > Rounding) Follow(now, put); put = now; } }

        /// The user's mouse wanted to go there from where the pointer is, and it was held back.
        public void Wanted(Point to, Point from) { lock (gate) Follow(to, from); }

        /// The pointer goes back to the user before the click is over; to that place.
        public Point Back() { lock (gate) { Moved = true; return put = at; } }

        /// The user has a button down: the pointer belongs where it is.
        public void Stay(Point now) { lock (gate) { at = put = now; Moved = true; } }

        /// A mouse says how far it went, a pen or a remote screen where it is. That is near where it was before, and not
        /// near where the engine put the pointer.
        void Follow(Point to, Point from)
        {
            if (to == from) return;
            at = Far(to, at) < Far(to, from) ? to : new Point(at.X + to.X - from.X, at.Y + to.Y - from.Y);
            Moved = true;
        }

        static int Far(Point a, Point b) { return Math.Max(Math.Abs(a.X - b.X), Math.Abs(a.Y - b.Y)); }
    }

    /// Goes along with one press of the engine, from before the pointer is put there until Windows has taken its letting go.
    /// Until then the moves of every other mouse are held back, or a hand that is on the mouse would take the pointer away
    /// again; never for longer than HoldMs, whatever else happens. When Windows is about to hand the press over, `free` is
    /// asked once, with the place where it would land, and one that would land elsewhere is taken back whole, with its
    /// letting go. Buttons and wheel of the user always pass, and other programs' (remote control, a mouse shared between
    /// computers): a button of theirs ends the holding, and the press of the engine is taken back. Before their press goes on,
    /// `toUser` puts the pointer where their hand is: they mean what is there, not the button the engine was about to press.
    class LastLook
    {
        public const long HoldMs = 120;
        const long Move = 0x200;
        readonly Func<Point, bool> free;
        readonly UserPointer user;
        readonly Func<long> clock; // milliseconds since the holding began
        readonly Action<Point> toUser;
        long over = -1;
        bool looked;
        public bool Held { get; private set; }
        /// The user pressed a button first.
        public bool Theirs { get; private set; }
        /// How long moves were held back.
        public long HeldMs { get { return Math.Min(over < 0 ? clock() : over, HoldMs); } }

        public LastLook(Func<Point, bool> free, UserPointer user, Func<long> clock, Action<Point> toUser = null) { this.free = free; this.user = user; this.clock = clock; this.toUser = toUser; }

        /// Whether this event of the mouse is taken back. what: its message; ours: the engine sent it; at: where it happens,
        /// for a move where the pointer would go; now: where the pointer is.
        public bool Takes(long what, bool ours, Point at, Point now)
        {
            if (what == Move)
            {
                if (ours || over >= 0 || clock() >= HoldMs) return false;
                user.Wanted(at, now);
                return true;
            }
            if (!ours)
            {
                if (!Down(what)) return false;
                bool first = !looked && over < 0 && clock() < HoldMs;
                if (!looked) GiveWay();
                Release();
                if (first && toUser != null) toUser(user.Back());
                return false;
            }
            if (!looked)
            {
                looked = true;
                // Without an answer nothing is pressed; and an error here would end the whole engine.
                try { Held = Theirs || !free(at); }
                catch (Exception) { Held = true; }
            }
            if (!Down(what)) Release();
            return Held;
        }

        /// The user has a button down: this press is not made.
        public void GiveWay() { Theirs = Held = true; }

        /// Something takes the pointer away although the moves are held back: this press is not made.
        public void Miss() { Missed = Held = true; }
        public bool Missed { get; private set; }

        /// The user's mouse is free again.
        public void Release() { if (over < 0) over = clock(); }

        static bool Down(long what) { return what == 0x201 || what == 0x204 || what == 0x207 || what == 0x20B; }
    }

    /// Runs work on a thread of its own and waits only so long for it: an app that hangs holds that thread, not the engine.
    static class Aside
    {
        /// False when the time was up; the work goes on until its app answers. `check` may throw to stop waiting (Esc).
        public static bool Run(Action work, int ms, Action check)
        {
            Exception error = null;
            var done = new ManualResetEvent(false);
            var clock = System.Diagnostics.Stopwatch.StartNew();
            new Thread(() =>
            {
                try { work(); }
                catch (Exception e) { error = e; }
                done.Set();
            }) { IsBackground = true, Name = "elements" }.Start();
            while (!done.WaitOne(10))
            {
                check();
                if (clock.ElapsedMilliseconds >= ms) return false;
            }
            if (error != null) throw new Exception(error.Message, error);
            return true;
        }
    }
}
