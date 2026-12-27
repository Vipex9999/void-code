// Tests for engine/Pictures.cs without a screen: the pictures are painted here. computer-use-engine.test.mjs compiles it
// together with Settle.cs and runs it; prints "ok <name>" per case, ends with 1 when one fails.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Linq;

namespace VoidCode.ComputerUse
{
    static class PicturesTest
    {
        static readonly Size Display = new Size(403, 201); // no whole number of cells
        static readonly Rectangle Button = new Rectangle(100, 40, 60, 20), Field = new Rectangle(300, 120, 80, 40);
        static readonly List<Rectangle> All = new List<Rectangle>();

        /// The display with these areas painted, on white.
        static Bitmap Screen(params object[] painted)
        {
            var picture = new Bitmap(Display.Width, Display.Height, PixelFormat.Format24bppRgb);
            using (var g = Graphics.FromImage(picture))
            {
                g.Clear(Color.White);
                for (int i = 0; i < painted.Length; i += 2)
                    using (var brush = new SolidBrush((Color)painted[i + 1])) g.FillRectangle(brush, (Rectangle)painted[i]);
            }
            return picture;
        }

        static void Is(bool condition, string what) { if (!condition) throw new Exception(what); }
        static string Text(List<Rectangle> areas) { return areas == null ? "null" : string.Join(" ", areas); }

        static void Changed(List<Rectangle> got, params Rectangle[] expected)
        {
            Is(got != null && got.Count == expected.Length && expected.All(got.Contains), "changed " + Text(got));
        }

        /// Whether a click in the middle of an area would be let through while the display looks like `now`.
        static bool Same(KnownPicture known, Rectangle area, Bitmap now)
        {
            using (now)
            {
                var spot = known.Around(area.X + area.Width / 2, area.Y + area.Height / 2);
                using (var patch = now.Clone(spot, PixelFormat.Format24bppRgb)) return known.Difference(spot, patch) < 24;
            }
        }

        static void Give(KnownPicture known, int number, params Rectangle[] areas)
        {
            foreach (var part in known.Give(number, new List<Rectangle>(areas))) part.Dispose();
        }

        static void Throws(Action action, string what)
        {
            try { action(); }
            catch (Exception) { return; }
            throw new Exception(what);
        }

        static void Main()
        {
            var cases = new Dictionary<string, Action>
            {
                { "nothing seen yet: nothing to compare with, no spot is known", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            Is(known.Around(50, 50).IsEmpty, "spot");
                            using (var now = Screen()) Is(known.Compare(1, now, 0) == null, "compared");
                        }
                    } },
                { "nothing changed: no areas, and the next look compares with the same", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(Screen(Button, Color.Red));
                            Changed(known.Compare(1, Screen(Button, Color.Red), 0));
                            Throws(() => known.Give(1, All), "there is nothing to give");
                            Changed(known.Compare(2, Screen(), 0), Button);
                        }
                    } },
                { "where it changed, in whole cells and never beyond the edge; also a blinking text cursor", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(Screen());
                            Changed(known.Compare(1, Screen(Button, Color.Red, Field, Color.Blue), 0), Button, Field);
                            Changed(known.Compare(2, Screen(new Rectangle(401, 199, 1, 1), Color.Red), 0), new Rectangle(400, 196, 3, 4));
                            Changed(known.Compare(3, Screen(new Rectangle(200, 80, 1, 16), Color.Black), 0), new Rectangle(200, 80, 4, 16));
                            Changed(known.Compare(4, Screen(Button, Color.FromArgb(248, 248, 248)), 0)); // too little to see
                        }
                    } },
                { "a part is what the display shows there, in full resolution", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(Screen());
                            known.Compare(1, Screen(Button, Color.Red), 0);
                            var parts = known.Give(1, new List<Rectangle> { new Rectangle(90, 30, 80, 40), Field });
                            Is(parts.Count == 2 && parts[0].Size == new Size(80, 40) && parts[1].Size == Field.Size, "sizes");
                            Is(parts[0].GetPixel(9, 10).ToArgb() == Color.White.ToArgb() && parts[0].GetPixel(10, 10).ToArgb() == Color.Red.ToArgb(), "pixels");
                            foreach (var part in parts) part.Dispose();
                        }
                    } },
                { "only the given part becomes known: what changed elsewhere is refused, and found again the next time", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(Screen());
                            Func<Bitmap> now = () => Screen(Button, Color.Red, Field, Color.Blue);
                            Changed(known.Compare(1, now(), 0), Button, Field);
                            Give(known, 1, Button);
                            known.Seen(1);
                            Is(Same(known, Button, now()), "the button was given");
                            Is(!Same(known, Field, now()), "the field was not");
                            Changed(known.Compare(2, now(), 0), Field);
                        }
                    } },
                { "a part counts only once the model has seen it", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(Screen());
                            known.Compare(1, Screen(Button, Color.Red), 0);
                            Give(known, 1, Button);
                            Is(!Same(known, Button, Screen(Button, Color.Red)), "given, not seen");
                            known.Seen(7); // another one
                            Is(Same(known, Button, Screen()), "still the picture before");
                            known.Seen(1);
                            Is(Same(known, Button, Screen(Button, Color.Red)), "seen");
                        }
                    } },
                { "compared but never given: the model knows nothing of it", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(Screen());
                            known.Compare(1, Screen(Button, Color.Red), 0);
                            known.Seen(1);
                            Is(!Same(known, Button, Screen(Button, Color.Red)), "never given");
                            Changed(known.Compare(2, Screen(Button, Color.Red), 0), Button);
                            Throws(() => known.Give(1, All), "an older number");
                        }
                    } },
                { "parts add up: after a held picture the next one is compared with that", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(Screen());
                            known.Compare(1, Screen(Button, Color.Red), 0);
                            Give(known, 1, Button);
                            Func<Bitmap> now = () => Screen(Button, Color.Red, Field, Color.Blue);
                            Changed(known.Compare(2, now(), 1), Field);
                            Give(known, 2, Field);
                            Is(!Same(known, Button, now()) && !Same(known, Field, now()), "neither is seen yet");
                            known.Seen(2);
                            Is(Same(known, Button, now()) && Same(known, Field, now()), "both are");
                            using (var other = Screen()) Is(known.Compare(3, other, 2) == null, "2 is no longer held");
                        }
                    } },
                { "all of it: the picture itself, and it is known everywhere once seen", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(Screen());
                            Func<Bitmap> now = () => Screen(Button, Color.Red, Field, Color.Blue);
                            known.Compare(1, now(), 0);
                            var parts = known.Give(1, All);
                            Is(parts.Count == 1 && parts[0].Size == Display, "whole");
                            parts[0].Dispose();
                            known.Seen(1);
                            Is(Same(known, Button, now()) && Same(known, Field, now()), "known");
                            Changed(known.Compare(2, now(), 0));
                        }
                    } },
                { "a whole held picture is a start too, and one that is taken ends what was held", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Hold(1, Screen());
                            Is(known.Around(50, 50).IsEmpty, "not seen yet");
                            using (var other = Screen()) Is(known.Compare(2, other, 5) == null, "5 was never held");
                            Changed(known.Compare(2, Screen(Button, Color.Red), 1), Button);
                            Give(known, 2, Button);
                            known.Take(Screen(Field, Color.Blue));
                            known.Seen(2);
                            Is(Same(known, Field, Screen(Field, Color.Blue)) && Same(known, Button, Screen()), "the taken one");
                        }
                    } },
                { "a display that changed its size: nothing to compare with", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(new Bitmap(200, 100, PixelFormat.Format24bppRgb));
                            using (var now = Screen()) Is(known.Compare(1, now, 0) == null, "compared");
                        }
                    } },
                { "a part that is not on the picture is refused", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(Screen());
                            known.Compare(1, Screen(Button, Color.Red), 0);
                            Throws(() => known.Give(1, new List<Rectangle> { new Rectangle(390, 0, 20, 20) }), "beyond the edge");
                            Throws(() => known.Give(1, new List<Rectangle> { new Rectangle(10, 10, 0, 5) }), "empty");
                            Give(known, 1, Button); // still there
                        }
                    } },
                { "the spot around a point: 9 × 9, fewer in the corner, none beside the display", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(Screen());
                            Is(known.Around(100, 50) == new Rectangle(96, 46, 9, 9), "middle");
                            Is(known.Around(402, 0) == new Rectangle(398, 0, 5, 5), "corner " + known.Around(402, 0));
                            Is(known.Around(403, 0).IsEmpty && known.Around(5, -1).IsEmpty, "beside");
                            using (var now = Screen(new Rectangle(380, 0, 23, 20), Color.Red))
                            using (var patch = now.Clone(known.Around(402, 0), PixelFormat.Format24bppRgb))
                                Is(known.Difference(known.Around(402, 0), patch) > 24, "a changed corner is noticed");
                        }
                    } },
                { "many small changes: few areas, and none is left out", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(Screen());
                            var dots = new List<Rectangle>();
                            for (int i = 0; i < 30; i++) dots.Add(new Rectangle(i % 10 * 40, i / 10 * 60, 6, 6));
                            var areas = known.Compare(1, Screen(dots.SelectMany(d => new object[] { d, Color.Black }).ToArray()), 0);
                            Is(areas.Count <= 12 && dots.All(d => areas.Any(a => a.Contains(d))), Text(areas));
                        }
                    } },
                { "whatever is painted, given and seen: known is exactly what was given", Anything },
                { "a large display is compared quickly", () =>
                    {
                        using (var known = new KnownPicture())
                        {
                            known.Take(new Bitmap(3840, 2160, PixelFormat.Format24bppRgb));
                            var clock = System.Diagnostics.Stopwatch.StartNew();
                            Changed(known.Compare(1, new Bitmap(3840, 2160, PixelFormat.Format24bppRgb), 0));
                            Is(clock.ElapsedMilliseconds < 1000, clock.ElapsedMilliseconds + " ms"); // about 30 on a usual PC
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

        /// A display of 10 × 5 fields in changing colours. `model` is what the model puts together from what it is given.
        static void Anything()
        {
            const int Columns = 10, Rows = 5, Size = 40;
            var random = new Random(7);
            var colours = new[] { Color.White, Color.Red, Color.Blue, Color.Black };
            var screen = new int[Columns * Rows];
            Func<int, Rectangle> place = i => new Rectangle(i % Columns * Size, i / Columns * Size, Size, Size);
            Func<Bitmap> shot = () => Screen(Enumerable.Range(0, screen.Length).SelectMany(i => new object[] { place(i), colours[screen[i]] }).ToArray());
            using (var known = new KnownPicture())
            {
                known.Take(shot());
                int[] seen = (int[])screen.Clone(), given = null;
                int held = 0;
                for (int number = 1; number <= 400; number++)
                {
                    for (int i = random.Next(4); i > 0; i--) screen[random.Next(screen.Length)] = random.Next(colours.Length);
                    if (held > 0 && random.Next(2) == 0) { known.Seen(held); seen = given; held = 0; }
                    var before = held > 0 ? given : seen;
                    var areas = known.Compare(number, shot(), held);
                    for (int i = 0; i < screen.Length; i++)
                        Is(before[i] == screen[i] || areas.Any(a => a.Contains(place(i))), number + ": field " + i + " changed");
                    if (areas.Count > 0 && random.Next(4) > 0)
                    {
                        // Some of the fields only, or everything.
                        var some = random.Next(5) == 0 ? new int[0] : Enumerable.Range(0, screen.Length).Where(i => random.Next(3) == 0).ToArray();
                        if (some.Length > 0 || random.Next(2) == 0)
                        {
                            Give(known, number, some.Select(place).ToArray());
                            var next = (int[])before.Clone();
                            foreach (int i in some.Length > 0 ? some : Enumerable.Range(0, screen.Length)) next[i] = screen[i];
                            given = next;
                            held = number;
                        }
                    }
                    using (var now = shot())
                        for (int i = 0; i < screen.Length; i++)
                        {
                            var spot = known.Around(place(i).X + Size / 2, place(i).Y + Size / 2);
                            using (var patch = now.Clone(spot, PixelFormat.Format24bppRgb))
                                Is(known.Difference(spot, patch) < 24 == (seen[i] == screen[i]), number + ": field " + i);
                        }
                }
            }
        }
    }
}
