"""Pictures of the phone app, drawn here from scratch: the launcher icon, the marks Android tints, and the welcome art.

The mark is the PC app's: a black terminal tile, white prompt, gold cursor (tools/make-icons.py). On a phone it sits on a
light ground: so it stands apart from the many white shapes on black between which it lies.
    python tools/make-phone-icons.py            writes void/assets/phone/
"""
import math
import os
import random
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "void", "assets", "phone")
GOLD, WHITE, GREY = (255, 200, 90, 255), (255, 255, 255, 255), (150, 150, 152, 255)
INK = (12, 12, 14, 255)
S = 4  # drawn four times as large, then scaled down


def canvas(w, h=None):
    return Image.new("RGBA", (w * S, (h or w) * S), (0, 0, 0, 0))


def done(im, w, h=None):
    return im.resize((w, h or w), Image.LANCZOS)


def stroke(d, pts, width, fill):
    d.line(pts, fill=fill, width=round(width), joint="curve")
    r = width / 2
    for x, y in (pts[0], pts[-1]):
        d.ellipse([x - r, y - r, x + r, y + r], fill=fill)


def prompt(d, x, y, size, white, gold, weight=0.105):
    """The prompt and the cursor inside a square of `size` at (x, y)."""
    p = lambda a, b: (x + a * size, y + b * size)
    stroke(d, [p(.27, .36), p(.47, .55), p(.27, .74)], weight * size, white)
    d.rectangle([*p(.545, .69), *p(.775, .69 + weight * .82)], fill=gold)


def tile(d, x, y, size, border=None):
    d.rounded_rectangle([x, y, x + size, y + size], radius=.19 * size, fill=INK, outline=border, width=round(.026 * size))
    for i in range(3):
        cx, cy, r = x + (.235 + i * .1) * size, y + .19 * size, .029 * size
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=GOLD if i == 0 else GREY)
    prompt(d, x, y, size, WHITE, GOLD, .092)


def save(im, name):
    im.save(os.path.join(OUT, name), optimize=True)


def foreground():
    # Android cuts the icon to a circle of 288 pixels and promises 264 of them: the tile's corners stay inside.
    im = canvas(432)
    side = 208
    tile(ImageDraw.Draw(im), (432 - side) / 2 * S, (432 - side) / 2 * S, side * S)
    return done(im, 432)


def mono():
    # One colour: the outline of the tile with the prompt, for themed icons.
    im = canvas(432)
    d = ImageDraw.Draw(im)
    side, at = 208 * S, (432 - 208) / 2 * S
    d.rounded_rectangle([at, at, at + side, at + side], radius=.19 * side, outline=WHITE, width=round(.07 * side))
    prompt(d, at, at, side, WHITE, WHITE)
    return done(im, 432)


def notification():
    im = canvas(96)
    prompt(ImageDraw.Draw(im), -10 * S, -15 * S, 116 * S, WHITE, WHITE, .12)
    return done(im, 96)


def mark():
    im = canvas(420, 324)
    side = 236
    glow = canvas(420, 324)
    ImageDraw.Draw(glow).rounded_rectangle([88 * S, 40 * S, 332 * S, 284 * S], radius=48 * S, fill=(255, 226, 170, 70))
    im.alpha_composite(glow.filter(ImageFilter.GaussianBlur(16 * S)))
    tile(ImageDraw.Draw(im), 92 * S, 44 * S, side * S, border=WHITE)
    return done(im, 420, 324)


def soft(w, h, cx, cy, rx, ry, colour, power=2.0):
    """A round light that fades to nothing, computed small and scaled up (no banding: the noise of `horizon` hides it)."""
    f = 6
    im = Image.new("L", (w // f, h // f))
    px = im.load()
    for j in range(im.height):
        for i in range(im.width):
            q = math.hypot((i * f - cx) / rx, (j * f - cy) / ry)
            px[i, j] = round(255 * max(0, 1 - q) ** power)
    a = im.resize((w, h), Image.BICUBIC)
    out = Image.new("RGBA", (w, h), colour[:3] + (0,))
    out.putalpha(a.point(lambda v: round(v * colour[3] / 255)))
    return out


def horizon():
    # Night with a first line of light. The curve is where welcomeMotion.ts lets the spark run: a circle around (320, 826)
    # with radius 598, in pictures three times that size.
    w, h, k = 1920, 1140, 3
    im = Image.new("RGBA", (w, h), (0, 0, 0, 255))
    im.alpha_composite(soft(w, h, 960, 690, 1000, 560, (120, 116, 108, 120)))
    im.alpha_composite(soft(w, h, 960, 690, 560, 210, (255, 200, 90, 70)))
    d = ImageDraw.Draw(im)
    rnd = random.Random(7)
    for _ in range(150):
        x, y, v = rnd.randrange(w), rnd.randrange(560), rnd.randrange(30, 110)
        d.ellipse([x, y, x + 2, y + 2], fill=(v, v, v, 255))
    ball = Image.new("L", (w, h), 0)
    r = 598 * k
    box = [960 - r, 826 * k - r, 960 + r, 826 * k + r]
    ImageDraw.Draw(ball).ellipse(box, fill=255)
    im.paste((5, 5, 6, 255), (0, 0), ball)
    # The lit edge: brightest in the middle, gone at the sides.
    edge = Image.new("L", (w, h), 0)
    ImageDraw.Draw(edge).ellipse(box, outline=255, width=4)
    fade = Image.new("L", (w, 1))
    fade.putdata([round(255 * max(0, 1 - abs(x - 960) / 900) ** 1.4) for x in range(w)])
    line = Image.new("L", (w, h), 0)
    line.paste(edge, (0, 0), fade.resize((w, h)))
    light = Image.new("RGBA", (w, h), (255, 236, 200, 0))
    light.putalpha(line.filter(ImageFilter.GaussianBlur(9)))
    im.alpha_composite(light)
    light = Image.new("RGBA", (w, h), (255, 246, 226, 0))
    light.putalpha(line.filter(ImageFilter.GaussianBlur(1)))
    im.alpha_composite(light)
    # The page below is black: the picture ends in black, without an edge.
    end = Image.new("L", (1, h))
    end.putdata([round(255 * min(1, (h - 1 - y) / 330)) for y in range(h)])
    return Image.composite(im.convert("RGB"), Image.new("RGB", (w, h)), end.resize((w, h)))


def orbits():
    # The three paths the lights take (the numbers are welcomeMotion.ts's), hair-thin.
    im = canvas(960, 405)
    d = ImageDraw.Draw(im)
    k = 1.5 * S
    for cx, cy, a, b, tilt in ((322, 155, 185, 44, -18), (312, 159, 215, 68, 14), (322, 156, 254, 66, -13)):
        t = math.radians(tilt)
        pts = []
        for n in range(361):
            u = math.radians(n)
            x, y = a * math.cos(u), b * math.sin(u)
            pts.append(((cx + x * math.cos(t) - y * math.sin(t)) * k, (cy + x * math.sin(t) + y * math.cos(t)) * k))
        d.line(pts, fill=(255, 255, 255, 46), width=round(1.1 * S))
    return done(im, 1920, 810)


def light():
    im = soft(192, 192, 96, 96, 60, 60, (255, 214, 130, 170), 2.4)
    ImageDraw.Draw(im).ellipse([88, 88, 104, 104], fill=(255, 246, 226, 255))
    return im


def trail():
    im = Image.new("RGBA", (240, 12), (255, 214, 130, 0))
    a = Image.new("L", (240, 1))
    a.putdata([round(200 * (x / 239) ** 2) for x in range(240)])
    im.putalpha(a.resize((240, 12)))
    clear = Image.new("L", (240, 12), 0)
    ImageDraw.Draw(clear).rectangle([0, 4, 239, 7], fill=255)
    im.putalpha(Image.composite(im.getchannel("A"), Image.new("L", (240, 12), 0), clear))
    return im


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    save(foreground(), "android-icon-foreground.png")
    save(mono(), "android-icon-mark.png")
    save(notification(), "android-notification-icon.png")
    save(mark(), "welcome-mark.png")
    horizon().save(os.path.join(OUT, "welcome-horizon.jpg"), quality=88, optimize=True)
    save(orbits(), "welcome-orbits.png")
    save(light(), "welcome-light.png")
    save(trail(), "welcome-trail.png")
    save(soft(384, 132, 192, 66, 190, 40, (255, 222, 160, 235), 2.6), "welcome-spark.png")
