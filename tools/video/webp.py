"""Animated WebP from an MP4, with libwebp's own animation encoder (Pillow) instead of ffmpeg's.

ffmpeg's libwebp_anim leaves stale blocks in still, dark parts (a fade into a quiet end card keeps traces of the
scene before); libwebp's encoder compares with what the viewer really sees, and a key frame every half second keeps
the picture clean.
    python webp.py <in.mp4> <out.webp> [width] [quality] [fps]
"""
import subprocess
import sys

from PIL import Image

src, out = sys.argv[1], sys.argv[2]
width = int(sys.argv[3]) if len(sys.argv) > 3 else 1000
quality = int(sys.argv[4]) if len(sys.argv) > 4 else 80
rate = sys.argv[5] if len(sys.argv) > 5 else None  # fewer frames than the MP4, for a smaller file

probe = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate',
                        '-of', 'csv=p=0', src], capture_output=True, text=True, check=True).stdout.strip().split(',')
w0, h0 = int(probe[0]), int(probe[1])
num, den = (int(x) for x in probe[2].split('/'))
fps = float(rate) if rate else num / den
height = round(h0 * width / w0 / 2) * 2
size = width * height * 3

ff = subprocess.Popen(['ffmpeg', '-loglevel', 'error', '-i', src, '-vf', (f'fps={rate},' if rate else '') + f'scale={width}:{height}:flags=lanczos',
                       '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], stdout=subprocess.PIPE)
count = 0


def frames():
    """Streamed, so a long video never sits in memory as a whole."""
    global count
    while True:
        buf = ff.stdout.read(size)
        if len(buf) < size:
            return
        count += 1
        yield Image.frombytes('RGB', (width, height), buf)


stream = frames()
first = next(stream)
key = max(2, round(fps / 2))
first.save(out, format='WEBP', save_all=True, append_images=stream, duration=round(1000 / fps), loop=0,
           quality=quality, method=4, kmin=key - 1, kmax=key, allow_mixed=True)
ff.wait()
print(f'{out}: {count} frames at {fps:g} fps')
