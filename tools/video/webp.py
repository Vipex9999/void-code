"""Animated WebP from an MP4: small, and without traces of what was there before.

Neither ffmpeg's libwebp_anim nor libwebp's own animation encoder fits a film with dark, quiet parts: both leave out
what differs only a little from the frame before. In a slow fade every step is that little, so the old picture stays as
a ghost until the next key frame. Here each 16×16 block is compared with what was last sent of it: it is sent again as
soon as it is off by more than SLACK, however slowly it got there. Everything else stays transparent, so a still window
costs nothing and there is no need for key frames.
    python webp.py <in.mp4> <out.webp> [width] [quality] [fps]
Needs ffmpeg on PATH, and Pillow and numpy.
"""
import io
import struct
import subprocess
import sys

import numpy as np
from PIL import Image

BLOCK = 16
SLACK = 2  # of 255: more than the MP4 trembles by itself, less than the eye sees on black
GROUND = (0x13, 0x11, 0x11)  # the films' dark, for what is never seen

src, out = sys.argv[1], sys.argv[2]
width = int(sys.argv[3]) if len(sys.argv) > 3 else 1200
quality = int(sys.argv[4]) if len(sys.argv) > 4 else 74
fps = int(sys.argv[5]) if len(sys.argv) > 5 else 30

w0, h0 = (int(x) for x in subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
                                          '-of', 'csv=p=0', src], capture_output=True, text=True, check=True).stdout.strip().split(',')[:2])
width -= width % 2
height = round(h0 * width / w0 / 2) * 2
size = width * height * 3
ff = subprocess.Popen(['ffmpeg', '-loglevel', 'error', '-i', src, '-vf', f'fps={fps},scale={width}:{height}:flags=lanczos:out_range=full',
                       '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], stdout=subprocess.PIPE)


def chunk(name, data):
    return name + struct.pack('<I', len(data)) + data + b'\0' * (len(data) & 1)


def u24(n):
    return struct.pack('<I', n)[:3]


def picture(image):
    """One frame as the chunks an animation takes: the still WebP without its file header and VP8X."""
    buffer = io.BytesIO()
    image.save(buffer, format='WEBP', quality=quality, method=4, exact=True)
    data, at, parts = buffer.getvalue(), 12, b''
    while at < len(data):
        name, length = data[at:at + 4], struct.unpack('<I', data[at + 4:at + 8])[0]
        end = at + 8 + length + (length & 1)
        if name in (b'ALPH', b'VP8 ', b'VP8L'):
            parts += data[at:end]
        at = end
    return parts


def pixels(blocks):
    return np.repeat(np.repeat(blocks, BLOCK, axis=0), BLOCK, axis=1)[:height, :width]


rows, cols = -(-height // BLOCK), -(-width // BLOCK)
frames = []  # [x, y, width, height, duration in ms, chunks]
sent = None  # what the film showed when each block was last sent
count = 0
while True:
    raw = ff.stdout.read(size)
    if len(raw) < size:
        break
    now = np.frombuffer(raw, np.uint8).reshape(height, width, 3)
    # Whole milliseconds that do not drift: 33, 34, 33 …
    lasts = round((count + 1) * 1000 / fps) - round(count * 1000 / fps)
    count += 1
    if sent is None:
        sent = now.copy()
        frames.append([0, 0, width, height, lasts, picture(Image.fromarray(now))])
        continue
    off = np.abs(now.astype(np.int16) - sent).max(axis=2)
    off = np.pad(off, ((0, rows * BLOCK - height), (0, cols * BLOCK - width)))
    stale = off.reshape(rows, BLOCK, cols, BLOCK).max(axis=(1, 3)) > SLACK
    if not stale.any():
        frames[-1][4] += lasts
        continue
    ys, xs = np.flatnonzero(stale.any(axis=1)), np.flatnonzero(stale.any(axis=0))
    top, bottom = ys[0] * BLOCK, min(height, (ys[-1] + 1) * BLOCK)
    left, right = xs[0] * BLOCK, min(width, (xs[-1] + 1) * BLOCK)
    mask = pixels(stale)
    sent[mask] = now[mask]
    part, seen = now[top:bottom, left:right], mask[top:bottom, left:right]
    if seen.all():
        image = Image.fromarray(part)
    else:
        # A see-through block still colours the edge of its neighbour. So the ones next to a sent block keep their
        # picture, and only those farther away are one flat colour that costs nothing.
        near = np.pad(stale, 1)
        near = sum(np.roll(near, (dy, dx), (0, 1)) for dy in (-1, 0, 1) for dx in (-1, 0, 1))[1:-1, 1:-1] > 0
        part = np.where(pixels(near)[top:bottom, left:right, None], part, np.uint8(GROUND))
        image = Image.fromarray(np.dstack([part, seen.astype(np.uint8) * 255]))
    frames.append([int(left), int(top), int(right - left), int(bottom - top), lasts, picture(image)])
if ff.wait() or not frames:
    raise SystemExit(f'{src}: ffmpeg gave no frames')

ANIMATION, ALPHA = 0x02, 0x10
body = b'WEBP' + chunk(b'VP8X', bytes([ANIMATION | ALPHA, 0, 0, 0]) + u24(width - 1) + u24(height - 1))
body += chunk(b'ANIM', bytes([*GROUND, 0xff]) + struct.pack('<H', 0))  # 0: plays for ever
for x, y, w, h, lasts, data in frames:
    # Flags 0: laid over the frame before, which stays.
    body += chunk(b'ANMF', u24(x // 2) + u24(y // 2) + u24(w - 1) + u24(h - 1) + u24(lasts) + b'\0' + data)
with open(out, 'wb') as file:
    file.write(b'RIFF' + struct.pack('<I', len(body)) + body)
print(f'{out}: {count / fps:.1f} s, {len(frames)} of {count} frames differ, {(len(body) + 8) / 1024 / 1024:.1f} MB')
