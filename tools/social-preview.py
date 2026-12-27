"""Social preview for GitHub (Settings → General → Social preview): 1280x640, in the look of the app and its films.
Output: assets/social-preview.jpg. Upload it by hand; GitHub has no API for it.
JPEG, because WhatsApp only shows the large preview card for images well under 300 KB.
"""
import os
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
W, H, S = 1280, 640, 2  # drawn at twice the size, then made smaller
GOLD, WHITE, GREY = [(248, 214, 142), (224, 167, 78), (178, 124, 48)], (245, 243, 238), (168, 164, 156)
FONTS = "C:/Windows/Fonts/"


def font(size, bold=False):
    return ImageFont.truetype(FONTS + ("segoeuib.ttf" if bold else "segoeui.ttf"), size * S)


def mix(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def gold(size, down):
    """The app's gold: light, accent, deep."""
    im = Image.new("RGB", size)
    d = ImageDraw.Draw(im)
    n = size[1] if down else size[0]
    for i in range(n):
        t = i / max(1, n - 1)
        c = mix(GOLD[0], GOLD[1], t / 0.55) if t < 0.55 else mix(GOLD[1], GOLD[2], (t - 0.55) / 0.45)
        d.line([(0, i), (size[0], i)] if down else [(i, 0), (i, size[1])], fill=c)
    return im


def stroke(d, points, width, scale, at, fill):
    d.line([(at[0] + x * scale, at[1] + y * scale) for x, y in points], fill=fill, width=round(width * scale))


# A calm ground with a warm light behind the window.
img = Image.new("RGB", (W * S, H * S), (15, 15, 17))
glow = Image.new("L", (W, H), 0)
ImageDraw.Draw(glow).ellipse((330, -260, 1330, 480), fill=70)
glow = glow.filter(ImageFilter.GaussianBlur(150)).resize(img.size)
img.paste(Image.new("RGB", img.size, (120, 88, 40)), (0, 0), glow)

# The app itself, reaching over the right edge.
shot = Image.open(os.path.join(ROOT, "assets", "token-optimizer.webp")).convert("RGBA")
width = 940 * S
shot = shot.resize((width, round(shot.height * width / shot.width)), Image.LANCZOS)
at = (612 * S, (H * S - shot.height) // 2)
shadow = Image.new("L", img.size, 0)
ImageDraw.Draw(shadow).rounded_rectangle((at[0], at[1] + 24 * S, at[0] + shot.width, at[1] + 24 * S + shot.height), 16 * S, fill=170)
img.paste((0, 0, 0), (0, 0), shadow.filter(ImageFilter.GaussianBlur(28 * S)))
img.paste(shot, at, shot)

# The name: icon, "VOID" as in void/assets/Wordmark.tsx, "Code".
d = ImageDraw.Draw(img)
left, top = 64 * S, 128 * S
icon = Image.open(os.path.join(ROOT, "void", "assets", "icons", "t3-black-web-icon-512x512.png")).convert("RGBA").resize((76 * S, 76 * S), Image.LANCZOS)
img.paste(icon, (left, top), icon)
k = 36 * S / 57
word = (left + 98 * S, top + 20 * S)
mask = Image.new("L", img.size, 0)
stroke(ImageDraw.Draw(mask), [(6, 0), (27, 51), (48, 0)], 12, k, word, 255)
tall = Image.new("RGB", img.size)
tall.paste(gold((round(60 * k), round(57 * k)), True), (round(word[0]), round(word[1])))
img.paste(tall, (0, 0), mask)
for x0, y0, x1, y1 in [(61, 0, 111, 12), (61, 45, 111, 57), (61, 0, 73, 57), (99, 0, 111, 57), (120, 0, 132, 57)]:
    d.rectangle([word[0] + x0 * k, word[1] + y0 * k, word[0] + x1 * k, word[1] + y1 * k], fill=WHITE)
outer = [(141, 0), (174.5, 0), (194, 18.5), (194, 38.5), (174.5, 57), (141, 57)]
inner = [(153, 12), (169.6, 12), (182, 23.5), (182, 33.5), (169.6, 45), (153, 45)]
hole = Image.new("L", img.size, 0)
h = ImageDraw.Draw(hole)
for points, value in ((outer, 255), (inner, 0)):
    h.polygon([(word[0] + x * k, word[1] + y * k) for x, y in points], fill=value)
img.paste(WHITE, (0, 0), hole)
d.text((word[0] + 212 * k, word[1] + 57 * k), "Code", font=font(47), fill=WHITE, anchor="ls")

# What it is, in one sentence, and what one gets.
y = 292 * S
for line in ("Your coding agents,", "with the tools they", "were missing"):
    d.text((left, y), line, font=font(48, True), fill=WHITE, anchor="ls")
    y += 58 * S
bar = Image.new("L", (84 * S, 4 * S), 0)
ImageDraw.Draw(bar).rounded_rectangle((0, 0, bar.width - 1, bar.height - 1), 2 * S, fill=255)
img.paste(gold(bar.size, False), (left, y - 28 * S), bar)
for i, line in enumerate(("Claude Code, Codex and more in one app.", "Free for Windows. Built on T3 Code, unofficial.")):
    d.text((left, y + (22 + i * 33) * S), line, font=font(22), fill=GREY, anchor="ls")

img = img.resize((W, H), Image.LANCZOS)
out = os.path.join(ROOT, "assets", "social-preview.jpg")
img.save(out, quality=92, optimize=True, progressive=True)
print(out, img.size, os.path.getsize(out) // 1024, "KB")
