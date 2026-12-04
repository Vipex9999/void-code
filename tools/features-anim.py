"""Void Code README: the feature animation (assets/features.gif), drawn from void/features/*/feature.json.

Clean, like the app: one card per feature slides in, its switch turns on in gold, and a last dashed card says
that more is on the way. No screenshots, so it does not age with the app's design. A new extension with a
"readme" block shows up here by itself: run this script and `node tools/readme-features.mjs`.
assets/features.source.json records what the picture was drawn from, so the build notices when it is behind
(void/tests/readme.test.mjs).

    python tools/features-anim.py        (Windows: needs Segoe UI)
"""
import hashlib
import json
import os

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
FEATURES = os.path.join(ROOT, "void", "features")
OUT = os.path.join(ROOT, "assets", "features.gif")
SOURCE = os.path.join(ROOT, "assets", "features.source.json")

# Same order and fields as loadFeatures/animInput in tools/readme-features.mjs.
features = []
for name in sorted(os.listdir(FEATURES)):
    path = os.path.join(FEATURES, name, "feature.json")
    if not os.path.isfile(path):
        continue
    data = json.load(open(path, encoding="utf8"))
    if data.get("readme"):
        features.append((data["readme"].get("order", 100), name, data))
features.sort(key=lambda f: (f[0], f[1]))
shown = [{"name": f[2]["name"], "tagline": f[2]["readme"]["tagline"]} for f in features]
digest = hashlib.sha256(json.dumps(shown, separators=(",", ":"), ensure_ascii=False).encode("utf8")).hexdigest()

S = 2  # drawn at twice the size, then scaled down: smooth edges in a GIF
FONTS = "C:/Windows/Fonts/"
f_name = ImageFont.truetype(FONTS + "seguisb.ttf", 21 * S)
f_text = ImageFont.truetype(FONTS + "segoeui.ttf", 17 * S)
f_head = ImageFont.truetype(FONTS + "seguisb.ttf", 15 * S)
f_mono = ImageFont.truetype(FONTS + "seguisb.ttf", 19 * S)

GOLD = (255, 200, 90)
BG = (13, 13, 14)
CARD = (22, 22, 24)
EDGE = (40, 40, 44)
TEXT = (236, 236, 238)
MUTED = (140, 140, 148)
FAINT = (84, 84, 92)
TRACK = (52, 52, 58)
KNOB = (245, 245, 247)

W = 1020
PAD = 28
GAP = 12
ROW = 84
HEAD = 58
H = HEAD + (ROW + GAP) * (len(shown) + 1) + PAD - GAP


def mix(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def ease(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def card(draw, y, shift, alpha, dashed=False):
    x0, x1 = (PAD + shift) * S, (W - PAD + shift) * S
    box = (x0, y * S, x1, (y + ROW) * S)
    if dashed:
        # An empty card, only its outline: the place the next feature takes.
        draw.rounded_rectangle(box, radius=14 * S, fill=BG, outline=mix(BG, EDGE, alpha), width=S)
    else:
        draw.rounded_rectangle(box, radius=14 * S, fill=mix(BG, CARD, alpha), outline=mix(BG, EDGE, alpha), width=S)
    return x0, x1


def switch(draw, x1, y, on, alpha):
    w, h = 46 * S, 26 * S
    x = x1 - 24 * S - w
    top = (y + (ROW - 26) // 2) * S
    track = mix(mix(BG, TRACK, alpha), GOLD, on)
    draw.rounded_rectangle((x, top, x + w, top + h), radius=h // 2, fill=track)
    knob = x + 3 * S + round((w - h) * on)
    draw.ellipse((knob, top + 3 * S, knob + h - 6 * S, top + h - 3 * S), fill=mix(BG, KNOB, alpha))


def badge(draw, x0, y, letter, on, alpha):
    size = 44 * S
    left, top = x0 + 20 * S, (y + (ROW - 44) // 2) * S
    draw.rounded_rectangle((left, top, left + size, top + size), radius=11 * S,
                           fill=mix(BG, mix((34, 34, 38), (52, 42, 22), on), alpha))
    colour = mix(BG, mix(MUTED, GOLD, on), alpha)
    tw = f_mono.getlength(letter)
    draw.text((left + (size - tw) / 2, top + size / 2), letter, fill=colour, font=f_mono, anchor="lm")
    return left + size + 18 * S


def frame(states, more):
    """states: per feature (appear 0..1, on 0..1); more: (appear 0..1, pulse 0..1) or None."""
    image = Image.new("RGB", (W * S, H * S), BG)
    draw = ImageDraw.Draw(image)
    draw.text((PAD * S, 26 * S), "Void Code", fill=TEXT, font=f_head, anchor="lm")
    vx = PAD * S + f_head.getlength("Void Code") + 12 * S
    draw.ellipse((vx, 23 * S, vx + 6 * S, 29 * S), fill=GOLD)
    draw.text((vx + 18 * S, 26 * S), "Extensions", fill=MUTED, font=f_head, anchor="lm")

    y = HEAD
    for feature, (appear, on) in zip(shown, states):
        if appear > 0:
            a = ease(appear)
            shift = round((1 - a) * 18)
            x0, x1 = card(draw, y, shift, a)
            tx = badge(draw, x0, y, feature["name"][0], ease(on), a)
            draw.text((tx, (y + 31) * S), feature["name"], fill=mix(BG, TEXT, a), font=f_name, anchor="lm")
            draw.text((tx, (y + 57) * S), feature["tagline"], fill=mix(BG, MUTED, a), font=f_text, anchor="lm")
            switch(draw, x1, y, ease(on), a)
        y += ROW + GAP

    if more is not None:
        appear, pulse = more
        a = ease(appear)
        x0, _ = card(draw, y, 0, a, dashed=True)
        cx, cy = x0 + 42 * S, (y + ROW // 2) * S
        for i in range(3):
            glow = 0.35 + 0.65 * max(0.0, 1 - abs(pulse * 3 - i - 0.5))
            r = 4 * S
            px = cx - 14 * S + i * 14 * S
            draw.ellipse((px - r, cy - r, px + r, cy + r), fill=mix(BG, mix(FAINT, GOLD, glow), a))
        draw.text((x0 + 82 * S, cy), "More on the way", fill=mix(BG, MUTED, a), font=f_name, anchor="lm")
    return image.resize((W, H), Image.LANCZOS)


frames = []  # (image, milliseconds)
states = [(0.0, 0.0) for _ in shown]
frames.append((frame(states, None), 500))
for i in range(len(shown)):
    for k in range(1, 5):
        states[i] = (k / 4, 0.0)
        frames.append((frame(states, None), 45))
    frames.append((frame(states, None), 250))
    for k in range(1, 5):
        states[i] = (1.0, k / 4)
        frames.append((frame(states, None), 45))
    frames.append((frame(states, None), 380))
for k in range(1, 5):
    frames.append((frame(states, (k / 4, 0.0)), 45))
for k in range(12):
    frames.append((frame(states, (1.0, (k % 6) / 6)), 140))
frames.append((frame(states, (1.0, 0.0)), 1800))

palette = [f.quantize(colors=64, method=Image.Quantize.MEDIANCUT) for f, _ in frames]
os.makedirs(os.path.dirname(OUT), exist_ok=True)
palette[0].save(OUT, save_all=True, append_images=palette[1:], duration=[ms for _, ms in frames], loop=0,
                optimize=True, disposal=1)
with open(SOURCE, "w", encoding="utf8", newline="\n") as out:
    json.dump({"sha256": digest, "features": shown}, out, indent=2, ensure_ascii=False)
    out.write("\n")
print(f"{OUT}: {len(frames)} frames, {os.path.getsize(OUT) // 1024} KB, {len(shown)} features")
