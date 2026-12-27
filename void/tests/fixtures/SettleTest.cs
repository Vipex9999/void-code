// Tests for engine/Settle.cs without a screen: looks and the clock are made up here. computer-use-engine.test.mjs
// compiles the two files together and runs them; prints "ok <name>" per case, ends with 1 when one fails.
using System;
using System.Collections.Generic;
using System.Drawing;

namespace VoidCode.ComputerUse
{
    static class SettleTest
    {
        static readonly Size Display = new Size(400, 200);
        const int White = 0xFFFFFF, Black = 0;
        const long App = 1, Menu = 2;

        /// A display at one moment: a white app window over all of it, plus what the test paints.
        class Scene
        {
            public readonly int[] Pixels = new int[Display.Width * Display.Height];
            public readonly Dictionary<long, Rectangle> Windows = new Dictionary<long, Rectangle> { { App, new Rectangle(Point.Empty, Display) } };
            public readonly List<Rectangle> Ignored = new List<Rectangle>();
            public Scene() { Paint(new Rectangle(Point.Empty, Display), White); }
            public void Paint(Rectangle part, int colour)
            {
                for (int y = part.Top; y < part.Bottom; y++)
                    for (int x = part.Left; x < part.Right; x++) Pixels[y * Display.Width + x] = colour;
            }
            public ScreenLook Look()
            {
                // As the engine does it: only the part with the windows is read.
                var area = Settling.Area(Windows, Display);
                var read = new int[area.Width * area.Height];
                for (int y = 0; y < area.Height; y++) Array.Copy(Pixels, (area.Top + y) * Display.Width + area.Left, read, y * area.Width, area.Width);
                return Settling.Shrink(read, area, Display, Windows, Ignored);
            }
        }

        class Ran { public SettleResult Result; public long Ms; public int Looks; }

        /// Runs with the values the service uses; `paint` draws the display as it is at a time. A look takes lookMs.
        static Ran Run(Action<Scene, long> paint, int lookMs = 10, Action<long> tick = null)
        {
            long time = 0;
            int looks = 0;
            var result = Settling.Run(() =>
            {
                var scene = new Scene();
                paint(scene, time);
                looks++;
                time += lookMs;
                return scene.Look();
            }, () => time, ms => { time += ms; if (tick != null) tick(time); }, 250, 120, 2000, 40);
            return new Ran { Result = result, Ms = time, Looks = looks };
        }

        static void Is(bool condition, string what) { if (!condition) throw new Exception(what); }

        static void Show(Ran r, bool changed, bool settled, long from, long to)
        {
            string got = "changed " + r.Result.Changed + ", settled " + r.Result.Settled + ", " + r.Ms + " ms, regions " + string.Join(" ", r.Result.Regions);
            Is(r.Result.Changed == changed && r.Result.Settled == settled && r.Ms >= from && r.Ms <= to, got);
        }

        static void Main()
        {
            var cases = new Dictionary<string, Action>
            {
                { "quiet at once", () => Show(Run((s, t) => { }), false, true, 250, 320) },
                { "one change, then quiet", () =>
                    {
                        var r = Run((s, t) => { if (t >= 60) s.Paint(new Rectangle(100, 40, 60, 20), Black); });
                        Show(r, true, true, 180, 300);
                        Is(r.Result.Regions.Count == 1 && r.Result.Regions[0] == new Rectangle(100, 40, 60, 20), "region " + r.Result.Regions[0]);
                    } },
                { "a window that opens late counts, also while it is empty", () =>
                    {
                        var menu = new Rectangle(200, 20, 80, 120);
                        var r = Run((s, t) => { if (t >= 200) s.Windows[Menu] = menu; });
                        Show(r, true, true, 320, 460);
                        Is(r.Result.Regions.Contains(menu), "the window is a region");
                    } },
                { "a menu that opens beside the app's window counts, an app without windows means the whole display", () =>
                    {
                        Action<Scene> small = s => s.Windows[App] = new Rectangle(0, 0, 200, 100);
                        Show(Run((s, t) => { small(s); if (t >= 200) s.Windows[Menu] = new Rectangle(240, 20, 80, 120); }), true, true, 320, 460);
                        Show(Run((s, t) => { s.Windows.Clear(); if (t >= 60) s.Paint(new Rectangle(300, 150, 40, 20), Black); }), true, true, 180, 300);
                    } },
                { "a window that closes or moves counts", () =>
                    {
                        Show(Run((s, t) => { if (t < 100) s.Windows[Menu] = new Rectangle(200, 20, 80, 120); }), true, true, 220, 340);
                        Show(Run((s, t) => { s.Windows[Menu] = new Rectangle(t < 300 ? (int)t / 4 : 80, 20, 80, 120); }), true, true, 420, 540);
                    } },
                { "an animation is waited for", () => Show(Run((s, t) => s.Paint(new Rectangle((int)Math.Min(t, 600) / 3, 40, 40, 40), Black)), true, true, 720, 860) },
                { "something that never stops ends at the limit", () => Show(Run((s, t) => s.Paint(new Rectangle((int)(t / 4 % 300), 40, 40, 40), Black)), true, false, 2000, 2080) },
                { "a blinking text cursor does not count", () => Show(Run((s, t) => { if (t / 50 % 2 == 0) s.Paint(new Rectangle(101, 42, 4, 40), Black); }), false, true, 250, 320) },
                { "a progress ring of small dots does", () => Show(Run((s, t) =>
                    {
                        int dot = (int)(t / 50 % 4);
                        s.Paint(new Rectangle(100 + dot % 2 * 12, 40 + dot / 2 * 12, 4, 4), Black);
                    }), true, false, 2000, 2080) },
                { "a slow fade adds up", () => Show(Run((s, t) => { int g = 255 - (int)Math.Min(100, t / 10); s.Paint(new Rectangle(100, 40, 60, 60), g << 16 | g << 8 | g); }), true, true, 1000, 1300) },
                { "ignored parts may move", () => Show(Run((s, t) =>
                    {
                        s.Ignored.Add(new Rectangle(0, 0, 400, 20));
                        s.Paint(new Rectangle((int)(t / 4 % 300), 0, 40, 20), Black);
                    }), false, true, 250, 320) },
                { "outside the watched window nothing counts", () => Show(Run((s, t) =>
                    {
                        s.Windows[App] = new Rectangle(0, 0, 200, 200);
                        s.Paint(new Rectangle(220 + (int)(t / 4 % 100), 40, 40, 40), Black);
                    }), false, true, 250, 320) },
                { "slow looks: at most half of the time, and still an end", () =>
                    {
                        var r = Run((s, t) => { }, 150);
                        Show(r, false, true, 250, 700);
                        var busy = Run((s, t) => s.Paint(new Rectangle((int)(t / 4 % 300), 40, 40, 40), Black), 150);
                        Show(busy, true, false, 2000, 2350);
                        Is(busy.Looks <= 8, busy.Looks + " looks");
                    } },
                { "Esc ends it", () =>
                    {
                        long at = 0;
                        try
                        {
                            Run((s, t) => s.Paint(new Rectangle((int)(t / 4 % 300), 40, 40, 40), Black), 10, time => { at = time; if (time > 500) throw new InvalidOperationException("Esc"); });
                        }
                        catch (InvalidOperationException) { Is(at < 600, "stopped at " + at); return; }
                        throw new Exception("went on");
                    } },
                { "many changes end up in few regions", () =>
                    {
                        var r = Run((s, t) => { if (t >= 60) for (int i = 0; i < 30; i++) s.Paint(new Rectangle(i % 10 * 40, i / 10 * 60, 16, 16), Black); });
                        Show(r, true, true, 180, 300);
                        Is(r.Result.Regions.Count <= 12, r.Result.Regions.Count + " regions");
                    } },
                { "cells: average colour, uneven edges, only part of the display read", () =>
                    {
                        var size = new Size(10, 6);
                        var area = Settling.Align(new Rectangle(5, 1, 5, 4), size);
                        Is(area == new Rectangle(4, 0, 6, 6), "aligned " + area);
                        var pixels = new int[36];
                        for (int i = 0; i < 36; i++) pixels[i] = unchecked((int)0xFF000000) | (i % 2 == 0 ? 0x204060 : 0x406080);
                        var look = Settling.Shrink(pixels, area, size, new Dictionary<long, Rectangle> { { App, new Rectangle(4, 0, 6, 6) } }, new List<Rectangle>());
                        Is(look.Columns == 3 && look.Rows == 2, "size");
                        Is(look.Cells[0] == -1 && look.Cells[3] == -1, "not watched");
                        foreach (int i in new[] { 1, 2, 4, 5 }) Is(look.Cells[i] == 0x305070, i + ": " + look.Cells[i].ToString("x"));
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
