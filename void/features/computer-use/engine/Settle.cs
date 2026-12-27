// Void Code computer use: when is the screen quiet again after an action? Only the arithmetic: it gets looks at the
// screen and a clock from outside (VoidComputer.cs), so it can be tested without a screen
// (void/tests/fixtures/SettleTest.cs).
//
// A look is a display in cells of 4×4 pixels, each with its average colour, and where the watched windows are. A
// menu or dialog that opens is a new window, so it counts as a change also before anything is drawn in it.
using System;
using System.Collections.Generic;
using System.Drawing;

namespace VoidCode.ComputerUse
{
    class ScreenLook
    {
        // Watched windows by handle; their rectangles, like all here, in pixels from the display's corner.
        public Dictionary<long, Rectangle> Windows = new Dictionary<long, Rectangle>();
        // One colour (0xRRGGBB) per cell, row by row; -1 where nothing is watched.
        public int[] Cells;
        public int Columns, Rows;
    }

    class SettleResult
    {
        public bool Changed, Settled;
        public readonly List<Rectangle> Regions = new List<Rectangle>();
    }

    static class Settling
    {
        public const int Cell = 4;
        // A text cursor (up to 4×40 pixels) touches at most this many cells; it blinks forever and does not count.
        const int CaretColumns = 2, CaretRows = 11;
        // Changed cells this close belong together, so the dots of a progress ring are one thing, not many cursors.
        const int Gap = 3;
        // A cell changed when one of its colours moved by more than this (of 255).
        public const int Tolerance = 8;
        const int MaxRegions = 12;

        /// Looks until nothing changed for firstMs from the start, or for quietMs after the last change; at timeoutMs
        /// it gives up (Settled is false: something keeps moving). `pause` and `look` may throw to end it (Esc).
        public static SettleResult Run(Func<ScreenLook> look, Func<long> clock, Action<int> pause, int firstMs, int quietMs, int timeoutMs, int everyMs)
        {
            var result = new SettleResult();
            long start = clock();
            var seen = look();
            long took = clock() - start;
            long looked = 0, changed = 0;
            while (true)
            {
                if (result.Changed ? looked - changed >= quietMs : looked >= firstMs)
                {
                    result.Settled = true;
                    return result;
                }
                if (clock() - start >= timeoutMs) return result;
                // Large screens take longer than a turn: then at most half of the time goes into looking.
                pause((int)Math.Max(1, Math.Max(everyMs - took, took)));
                looked = clock() - start;
                var now = look();
                took = clock() - start - looked;
                var regions = Compare(seen, now);
                if (regions.Count == 0) continue;
                // Compared with the last look that differed, not the last one: a slow fade adds up.
                seen = now;
                changed = looked;
                result.Changed = true;
                foreach (var region in regions) AddRegion(result.Regions, region);
            }
        }

        public static List<Rectangle> Compare(ScreenLook before, ScreenLook now)
        {
            var found = new List<Rectangle>();
            foreach (var window in before.Windows)
            {
                Rectangle there;
                if (now.Windows.TryGetValue(window.Key, out there) && there == window.Value) continue;
                if (!window.Value.IsEmpty) found.Add(window.Value);
                if (!there.IsEmpty) found.Add(there);
            }
            foreach (var window in now.Windows)
                if (!before.Windows.ContainsKey(window.Key) && !window.Value.IsEmpty) found.Add(window.Value);
            if (before.Columns == now.Columns && before.Rows == now.Rows) found.AddRange(ChangedAreas(before.Cells, now.Cells, now.Columns, now.Rows));
            return found;
        }

        static bool Differ(int a, int b)
        {
            if (a == b || a < 0 || b < 0) return false; // only what both looks watched
            return Math.Abs((a >> 16) - (b >> 16)) > Tolerance || Math.Abs((a >> 8 & 255) - (b >> 8 & 255)) > Tolerance || Math.Abs((a & 255) - (b & 255)) > Tolerance;
        }

        static List<Rectangle> ChangedAreas(int[] before, int[] now, int columns, int rows)
        {
            var open = new bool[now.Length];
            for (int i = 0; i < now.Length; i++) open[i] = Differ(before[i], now[i]);
            return Areas(open, columns, rows, false);
        }

        /// The changed cells (`open`, which is used up) as areas, with `all` also those no larger than a text cursor.
        public static List<Rectangle> Areas(bool[] open, int columns, int rows, bool all)
        {
            var found = new List<Rectangle>();
            var waiting = new Stack<int>();
            for (int i = 0; i < open.Length; i++)
            {
                if (!open[i]) continue;
                int left = columns, top = rows, right = 0, bottom = 0;
                open[i] = false;
                waiting.Push(i);
                while (waiting.Count > 0)
                {
                    int cell = waiting.Pop(), x = cell % columns, y = cell / columns;
                    left = Math.Min(left, x); right = Math.Max(right, x);
                    top = Math.Min(top, y); bottom = Math.Max(bottom, y);
                    for (int ny = Math.Max(0, y - Gap); ny <= Math.Min(rows - 1, y + Gap); ny++)
                        for (int nx = Math.Max(0, x - Gap); nx <= Math.Min(columns - 1, x + Gap); nx++)
                        {
                            int next = ny * columns + nx;
                            if (!open[next]) continue;
                            open[next] = false;
                            waiting.Push(next);
                        }
                }
                if (!all && right - left < CaretColumns && bottom - top < CaretRows) continue;
                found.Add(Rectangle.FromLTRB(left * Cell, top * Cell, (right + 1) * Cell, (bottom + 1) * Cell));
            }
            return found;
        }

        public static void AddRegion(List<Rectangle> regions, Rectangle region)
        {
            for (int i = 0; i < regions.Count; i++)
            {
                if (!regions[i].IntersectsWith(region)) continue;
                region = Rectangle.Union(regions[i], region);
                regions.RemoveAt(i);
                i = -1; // larger now: it may touch one looked at before
            }
            regions.Add(region);
            if (regions.Count <= MaxRegions) return;
            foreach (var other in regions) region = Rectangle.Union(region, other);
            regions.Clear();
            regions.Add(region);
        }

        public static int Cells(int pixels) { return (pixels + Cell - 1) / Cell; }

        /// `area` grown to whole cells, inside the display.
        public static Rectangle Align(Rectangle area, Size display)
        {
            return Rectangle.FromLTRB(area.Left / Cell * Cell, area.Top / Cell * Cell, Math.Min(display.Width, Cells(area.Right) * Cell), Math.Min(display.Height, Cells(area.Bottom) * Cell));
        }

        /// The part of a display that has to be read to watch these windows, in whole cells; all of it when there are none.
        public static Rectangle Area(Dictionary<long, Rectangle> windows, Size display)
        {
            var area = Rectangle.Empty;
            foreach (var window in windows.Values) area = area.IsEmpty ? window : Rectangle.Union(area, window);
            return Align(area.IsEmpty ? new Rectangle(Point.Empty, display) : area, display);
        }

        /// A look at a display of which only `area` was read: `pixels` holds it row by row (0xRRGGBB). Watched is what lies
        /// in `windows`, or everything when there are none, and not in `ignored`.
        public static ScreenLook Shrink(int[] pixels, Rectangle area, Size display, Dictionary<long, Rectangle> windows, List<Rectangle> ignored)
        {
            var look = new ScreenLook { Windows = windows, Columns = Cells(display.Width), Rows = Cells(display.Height) };
            look.Cells = new int[look.Columns * look.Rows];
            for (int i = 0; i < look.Cells.Length; i++) look.Cells[i] = -1;
            if (windows.Count == 0) Fill(look, area, 0);
            foreach (var rectangle in windows.Values) Fill(look, Rectangle.Intersect(rectangle, area), 0);
            foreach (var rectangle in ignored) Fill(look, Rectangle.Intersect(rectangle, area), -1);
            for (int y = area.Top; y < area.Bottom; y += Cell)
                for (int x = area.Left; x < area.Right; x += Cell)
                {
                    int cell = y / Cell * look.Columns + x / Cell;
                    if (look.Cells[cell] < 0) continue;
                    int w = Math.Min(Cell, area.Right - x), h = Math.Min(Cell, area.Bottom - y), count = w * h;
                    // Red and blue are added up side by side: 16 pixels of 255 fit into 16 bits.
                    int redBlue = 0, green = 0;
                    for (int row = 0; row < h; row++)
                    {
                        int at = (y - area.Top + row) * area.Width + x - area.Left;
                        for (int column = 0; column < w; column++)
                        {
                            int pixel = pixels[at + column];
                            redBlue += pixel & 0xFF00FF;
                            green += pixel >> 8 & 0xFF;
                        }
                    }
                    look.Cells[cell] = (redBlue >> 16 & 0xFFFF) / count << 16 | green / count << 8 | (redBlue & 0xFFFF) / count;
                }
            return look;
        }

        static void Fill(ScreenLook look, Rectangle rectangle, int value)
        {
            if (rectangle.Width <= 0 || rectangle.Height <= 0) return;
            for (int y = rectangle.Top / Cell; y < Cells(rectangle.Bottom); y++)
                for (int x = rectangle.Left / Cell; x < Cells(rectangle.Right); x++) look.Cells[y * look.Columns + x] = value;
        }
    }
}
