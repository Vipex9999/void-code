"""App icon in the banner style: black terminal tile, white prompt, gold cursor. Small sizes are simplified."""
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "void", "assets", "icons")
os.makedirs(OUT, exist_ok=True)
GOLD, WHITE, GREY = (255, 200, 90, 255), (255, 255, 255, 255), (150, 150, 152, 255)
BG, BLACK = (12, 12, 14, 255), (0, 0, 0, 255)


def tile(size, full_bleed=False):
    s = 8 if size < 128 else 4
    b = size * s
    k = b / 1024
    im = Image.new("RGBA", (b, b), BLACK if full_bleed else (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    small = size <= 48
    m = (92 if full_bleed else (20 if small else 36)) * k
    d.rounded_rectangle([m, m, b - m - 1, b - m - 1], radius=(170 if full_bleed else 190) * k, fill=BG,
                        outline=WHITE, width=max(1, round((64 if small else 34) * k)))
    if not small:
        for i in range(3):
            cx, cy, r = (268 + i * 92) * k, 252 * k, 28 * k
            d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=GOLD if i == 0 else GREY)
    w = round((112 if small else 84) * k)
    pts = [(252, 300), (500, 520), (252, 740)] if small else [(262, 410), (480, 580), (262, 750)]
    pts = [(x * k, y * k) for x, y in pts]
    d.line(pts, fill=WHITE, width=w, joint="curve")
    for x, y in pts:
        d.ellipse([x - w / 2, y - w / 2, x + w / 2, y + w / 2], fill=WHITE)
    c = (540, 668, 790, 780) if small else (548, 700, 782, 786)
    d.rectangle([v * k for v in c], fill=GOLD)
    return im.resize((size, size), Image.LANCZOS)


def ico(path, sizes):
    ims = [tile(x) for x in sizes]
    ims[-1].save(path, format="ICO", sizes=[(x, x) for x in sizes], append_images=ims[:-1])


def j(n):
    return os.path.join(OUT, n)


ico(j("t3-black-windows.ico"), [16, 24, 32, 48, 64, 128, 256])
ico(j("t3-black-web-favicon.ico"), [16, 32, 48])
tile(16).save(j("t3-black-web-favicon-16x16.png"))
tile(32).save(j("t3-black-web-favicon-32x32.png"))
tile(180, True).save(j("t3-black-web-apple-touch-180.png"))
tile(192).save(j("t3-black-web-icon-192x192.png"))
tile(512).save(j("t3-black-web-icon-512x512.png"))
tile(1024, True).save(j("black-ios-1024.png"))
tile(1024).save(j("black-macos-1024.png"))
tile(1024).save(j("black-universal-1024.png"))

pv = Image.new("RGB", (800, 320), (28, 28, 32))
x = 20
for s in (256, 128, 64, 48, 32, 24, 16):
    t = tile(s)
    pv.paste(t, (x, 30), t)
    x += s + 24
pv.save(os.path.join(HERE, "icon-preview.png"))
