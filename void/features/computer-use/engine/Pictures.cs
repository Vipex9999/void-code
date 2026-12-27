// Void Code computer use: what the model has been given of a display. A click goes to a spot the model saw, so before it
// the spot is compared with exactly that, and with nothing the model did not get. Only the bookkeeping and the
// arithmetic: the pictures come from outside (VoidComputer.cs), so it can be tested without a screen
// (void/tests/fixtures/PicturesTest.cs).
//
// A picture that goes along with an action often shows only the parts that changed. What the model knows is then the
// picture before with these parts laid over it. Whatever changed elsewhere stays old here, and a click there is refused.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace VoidCode.ComputerUse
{
    /// One display.
    class KnownPicture : IDisposable
    {
        // What the model has seen; clicks are checked against it.
        Bitmap seen;
        // What it has been given since but has not answered to yet: its other actions of the same answer still mean `seen`.
        Bitmap held;
        int heldNumber;
        // Just taken and compared with `basis`; Give says what the model gets of it.
        Bitmap fresh, basis;
        int freshNumber;

        /// The model gets this picture and it counts at once.
        public void Take(Bitmap picture)
        {
            DropFresh();
            DropHeld();
            Replace(ref seen, picture);
        }

        /// The model gets this picture; it counts once Seen says so.
        public void Hold(int number, Bitmap picture)
        {
            DropFresh();
            Replace(ref held, picture);
            heldNumber = number;
        }

        /// The model has seen the held picture with this number.
        public void Seen(int number)
        {
            if (number <= 0 || held == null || heldNumber != number) return;
            DropFresh();
            Replace(ref seen, held);
            held = null;
        }

        /// Where `picture` differs from what the model has been given: the held picture `after`, or with 0 the one it has
        /// seen. Null when there is none to compare with; then the caller keeps the picture. Otherwise it is kept here
        /// until Give; when nothing changed, all stays as it is.
        public List<Rectangle> Compare(int number, Bitmap picture, int after)
        {
            DropFresh();
            var before = after == 0 ? seen : held != null && heldNumber == after ? held : null;
            if (before == null || before.Size != picture.Size) return null;
            var changed = Changes(before, picture);
            if (changed.Count == 0)
            {
                picture.Dispose();
                return changed;
            }
            fresh = picture;
            basis = before;
            freshNumber = number;
            return changed;
        }

        /// The parts the model gets of the picture just compared, or all of it when none are named. From now on they are
        /// what it knows there, as a held picture. The caller disposes them.
        public List<Bitmap> Give(int number, List<Rectangle> areas)
        {
            if (fresh == null || freshNumber != number) throw new Exception("no picture " + number);
            var whole = new Rectangle(Point.Empty, fresh.Size);
            foreach (var area in areas)
                if (area.Width < 1 || area.Height < 1 || !whole.Contains(area)) throw new Exception("not a part of the picture: " + area);
            var parts = new List<Bitmap>();
            foreach (var area in areas.Count > 0 ? areas : new List<Rectangle> { whole }) parts.Add(fresh.Clone(area, PixelFormat.Format24bppRgb));
            var known = areas.Count > 0 ? basis.Clone(whole, PixelFormat.Format24bppRgb) : fresh;
            foreach (var area in areas) Copy(fresh, known, area);
            if (known == fresh) fresh = null;
            Hold(number, known);
            return parts;
        }

        /// The 9×9 pixels around a point, at the edge of the display fewer. Empty when the model has not seen it.
        public Rectangle Around(int x, int y)
        {
            if (seen == null) return Rectangle.Empty;
            var all = new Rectangle(Point.Empty, seen.Size);
            return all.Contains(x, y) ? Rectangle.Intersect(new Rectangle(x - 4, y - 4, 9, 9), all) : Rectangle.Empty;
        }

        /// How far `now` is from what the model has seen at `spot`: the average change per colour, 0 to 255.
        public double Difference(Rectangle spot, Bitmap now)
        {
            long sum = 0;
            for (int x = 0; x < spot.Width; x++)
                for (int y = 0; y < spot.Height; y++)
                {
                    var a = seen.GetPixel(spot.X + x, spot.Y + y);
                    var b = now.GetPixel(x, y);
                    sum += Math.Abs(a.R - b.R) + Math.Abs(a.G - b.G) + Math.Abs(a.B - b.B);
                }
            return sum / (spot.Width * spot.Height * 3.0);
        }

        /// The areas where two pictures of one size differ, in whole cells. Every pixel counts, also a blinking text cursor:
        /// what is left out here the model would not be told.
        static List<Rectangle> Changes(Bitmap before, Bitmap now)
        {
            int columns = Settling.Cells(now.Width), rows = Settling.Cells(now.Height);
            var open = new bool[columns * rows];
            var all = new Rectangle(Point.Empty, now.Size);
            var a = before.LockBits(all, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            try
            {
                var b = now.LockBits(all, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
                try
                {
                    int bytes = now.Width * 3;
                    byte[] old = new byte[bytes], current = new byte[bytes];
                    for (int y = 0; y < now.Height; y++)
                    {
                        Marshal.Copy(Row(a, y), old, 0, bytes);
                        Marshal.Copy(Row(b, y), current, 0, bytes);
                        int line = y / Settling.Cell * columns;
                        for (int i = 0; i < bytes; i++)
                            if (old[i] != current[i] && Math.Abs(old[i] - current[i]) > Settling.Tolerance) open[line + i / (3 * Settling.Cell)] = true;
                    }
                }
                finally { now.UnlockBits(b); }
            }
            finally { before.UnlockBits(a); }
            var regions = new List<Rectangle>();
            foreach (var area in Settling.Areas(open, columns, rows, true)) Settling.AddRegion(regions, Rectangle.Intersect(area, all));
            return regions;
        }

        static IntPtr Row(BitmapData data, int y) { return new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride); }

        static void Copy(Bitmap from, Bitmap to, Rectangle area)
        {
            var a = from.LockBits(area, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            try
            {
                var b = to.LockBits(area, ImageLockMode.WriteOnly, PixelFormat.Format24bppRgb);
                try
                {
                    var row = new byte[area.Width * 3];
                    for (int y = 0; y < area.Height; y++)
                    {
                        Marshal.Copy(Row(a, y), row, 0, row.Length);
                        Marshal.Copy(row, 0, Row(b, y), row.Length);
                    }
                }
                finally { to.UnlockBits(b); }
            }
            finally { from.UnlockBits(a); }
        }

        static void Replace(ref Bitmap place, Bitmap picture)
        {
            if (place != null && place != picture) place.Dispose();
            place = picture;
        }

        void DropFresh()
        {
            Replace(ref fresh, null);
            basis = null; // it is `seen` or `held`, which go on
        }

        void DropHeld()
        {
            Replace(ref held, null);
            heldNumber = 0;
        }

        public void Dispose()
        {
            DropFresh();
            DropHeld();
            Replace(ref seen, null);
        }
    }
}
