"""Void Code README-Banner (nach dem Vpex Discord-Banner): 3D-ASCII-Objekt (Raymarching) + Terminal + Glitch, nahtloser Loop.
Ausgabe: build/banner-frames/ (1020x360 = 17:6, Discord-Banner-Format), dann das README-Banner:
  ffmpeg -framerate 25 -i build/banner-frames/f%03d.png -c:v libwebp_anim -q:v 80 -compression_level 6 -loop 0 assets/banner.webp
"""
import math, os, random
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

W, H = 1020, 360
N = 120                      # Frames pro Loop (25 fps -> 4.8 s)
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "build", "banner-frames")
os.makedirs(OUT, exist_ok=True)

F = "C:/Windows/Fonts/"
f_cell = ImageFont.truetype(F + "CascadiaMono.ttf", 10)
f_term = ImageFont.truetype(F + "CascadiaMono.ttf", 22)
try:
    f_term.set_variation_by_name("Bold")
except Exception:
    f_term = ImageFont.truetype(F + "consolab.ttf", 22)
f_small = ImageFont.truetype(F + "CascadiaMono.ttf", 15)
f_jp = ImageFont.truetype(F + "YuGothB.ttc", 26)

GOLD = (255, 200, 90)
CW = f_cell.getlength("M"); CH = 11

rng = random.Random(1337)

# ---------------------------------------------------------------- Hex-Regen (Hintergrund)
cols = int(W / CW)
HEX = "0123456789ABCDEF"
rows_tile = 40                       # Kachelhöhe in Zeilen (Loop-Periode)
rain = []
for c in range(cols):
    if rng.random() < 0.45:
        speed = rng.choice([1, 1, 2])            # volle Kachel-Durchläufe pro Loop
        chars = [rng.choice(HEX) if rng.random() < 0.7 else " " for _ in range(rows_tile)]
        grey = rng.randint(30, 60)
        rain.append((c, speed, chars, grey))

# ---------------------------------------------------------------- 3D-Objekt (SDF)
OX0, OY0, OW, OH = 672, 10, 345, 345           # Bereich rechts
oc, orr = int(OW / CW), int(OH / CH)
RAMP = " .,:;-=+*#%@"

def rot(p, ax, ay):
    x, y, z = p
    c, s = math.cos(ay), math.sin(ay)
    x, z = c * x + s * z, -s * x + c * z
    c, s = math.cos(ax), math.sin(ax)
    y, z = c * y - s * z, s * y + c * z
    return x, y, z

def sd_boxframe(x, y, z, b=0.80, e=0.13):
    px, py, pz = np.abs(x) - b, np.abs(y) - b, np.abs(z) - b
    qx, qy, qz = np.abs(px + e) - e, np.abs(py + e) - e, np.abs(pz + e) - e
    def L(a, b_, c):
        return np.sqrt(np.maximum(a, 0)**2 + np.maximum(b_, 0)**2 + np.maximum(c, 0)**2) + \
            np.minimum(np.maximum(a, np.maximum(b_, c)), 0)
    return np.minimum(np.minimum(L(px, qy, qz), L(qx, py, qz)), L(qx, qy, pz))

def sd_gyrosphere(x, y, z):
    s = np.sqrt(x*x + y*y + z*z) - 1.0
    k = 4.2
    g = (np.sin(k*x)*np.cos(k*y) + np.sin(k*y)*np.cos(k*z) + np.sin(k*z)*np.cos(k*x))
    return np.maximum(s, np.abs(g) / k - 0.11)

def scene(x, y, z, t):
    m = 0.5 - 0.5 * math.cos(2 * math.pi * t)          # 0 -> 1 -> 0
    m = m * m * (3 - 2 * m)
    tw = 0.55 * math.sin(2 * math.pi * t)               # Twist
    a = tw * y
    ca, sa = np.cos(a), np.sin(a)
    x, z = ca * x - sa * z, sa * x + ca * z
    return (1 - m) * sd_boxframe(x, y, z) + m * sd_gyrosphere(x, y, z)

# Strahlen vorbereiten
ii, jj = np.meshgrid(np.arange(oc), np.arange(orr))
u = ((ii + 0.5) * CW - OW / 2) / (OH / 2)
v = -((jj + 0.5) * CH - OH / 2) / (OH / 2)
ro = np.array([0, 0, -2.75])
rd = np.stack([u, v, np.full_like(u, 1.55)], -1)
rd /= np.linalg.norm(rd, axis=-1, keepdims=True)
L = np.array([-0.55, 0.65, -0.55]); L /= np.linalg.norm(L)

def render_object(t):
    ax = 0.45 + 0.25 * math.sin(2 * math.pi * t)
    ay = 2 * math.pi * t
    # Rotation auf Kamera statt Objekt anwenden (inverse)
    def to_obj(px, py, pz):
        x, y, z = px, py, pz
        c, s = math.cos(-ax), math.sin(-ax)
        y, z = c * y - s * z, s * y + c * z
        c, s = math.cos(-ay), math.sin(-ay)
        x, z = c * x + s * z, -s * x + c * z
        return x, y, z
    dist = np.zeros(u.shape); hit = np.zeros(u.shape, bool)
    for _ in range(90):
        p = ro + rd * dist[..., None]
        x, y, z = to_obj(p[..., 0], p[..., 1], p[..., 2])
        d = scene(x, y, z, t)
        hit |= (d < 0.004) & (dist < 6)
        dist = np.where(hit, dist, dist + d * 0.6)
    p = ro + rd * dist[..., None]
    x, y, z = to_obj(p[..., 0], p[..., 1], p[..., 2])
    e = 0.002
    nx = scene(x + e, y, z, t) - scene(x - e, y, z, t)
    ny = scene(x, y + e, z, t) - scene(x, y - e, z, t)
    nz = scene(x, y, z + e, t) - scene(x, y, z - e, t)
    n = np.stack([nx, ny, nz], -1); n /= np.linalg.norm(n, axis=-1, keepdims=True) + 1e-9
    # Normale zurück in Kameraraum drehen
    nxw, nyw, nzw = rot((n[..., 0], n[..., 1], n[..., 2]), ax, ay)
    nw = np.stack([nxw, nyw, nzw], -1)
    diff = np.clip((nw * L).sum(-1), 0, 1)
    fres = (1 - np.abs((nw * rd).sum(-1))) ** 2
    lum = np.clip(0.12 + 0.8 * diff + 0.45 * fres, 0, 1)
    lum = np.where(hit, lum, -1)
    return lum

# ---------------------------------------------------------------- Terminal
LINES = [
    [("┌──(", (200, 200, 200)), ("vpex", GOLD), ("@", (200, 200, 200)), ("void", (255, 255, 255)), (")-[~/code]", (200, 200, 200))],
    [("└─$ ", (200, 200, 200)), ("git log --upstream", (255, 255, 255))],
    [("[*] ", (185, 185, 185)), ("upstream: synced daily", (245, 245, 245))],
    [("[*] ", (185, 185, 185)), ("features: ", (245, 245, 245)), ("██", (255, 255, 255)), (" loaded", (245, 245, 245))],
    [("[!] ", GOLD), ("status: UNOFFICIAL", (255, 255, 255))],
]
TX, TY, LH = 405, 92, 31
total_chars = sum(len(s) for line in LINES for s, _ in line)
TYPE_END, CLEAR_START = 72, 104

GLITCH = {33, 34, 61, 62, 63, 88, 104, 105, 106, 107, 108, 109}
grng = random.Random(7)
glitch_params = {f: [(grng.randint(0, H - 30), grng.randint(6, 40), grng.randint(-60, 60),
                      grng.random() < 0.35) for _ in range(grng.randint(3, 7))] for f in GLITCH}

def draw_terminal(d, f):
    if f >= CLEAR_START:
        return
    shown = total_chars if f >= TYPE_END else int(total_chars * f / TYPE_END)
    # Zeile 0 sofort (Prompt), danach tippen
    cnt = 0
    y = TY
    for li, line in enumerate(LINES):
        x = TX
        for seg, col in line:
            for ch in seg:
                if cnt >= shown and li > 0:
                    break
                txt = ch
                # unvorhersehbar: redacted-Balken flackern
                if ch == "█" and (f * 7 + x) % 23 == 0:
                    txt = "▒"
                d.text((x, y), txt, font=f_term, fill=col)
                x += f_term.getlength(ch)
                cnt += 1
        y += LH
    # Cursor
    if (f // 6) % 2 == 0:
        if shown < total_chars:
            # Cursor ans Tippende
            cnt = 0; cx, cy = TX, TY
            y = TY
            for li, line in enumerate(LINES):
                x = TX
                for seg, _ in line:
                    for ch in seg:
                        if cnt == shown:
                            cx, cy = x, y
                        x += f_term.getlength(ch); cnt += 1
                y += LH
        else:
            cx, cy = TX + f_term.getlength("[!] status: UNOFFICIAL") + 6, TY + LH * 4
        d.rectangle([cx + 1, cy + 4, cx + 11, cy + 25], fill=GOLD)

# ---------------------------------------------------------------- Perspektiv-Boden
VPX, HOR = 830, 238
def floor_layer(t):
    S = 2
    img = Image.new("L", (W * S, H * S), 0)
    d = ImageDraw.Draw(img)
    for k in range(-26, 27):
        xb = VPX + k * 70
        d.line([(VPX * S, HOR * S), (xb * S + (xb - VPX) * 6 * S, (H + 300) * S)], fill=70, width=S)
    spacing = 1.0
    for k in range(0, 14):
        z = (k + 1 - (t * 2) % 1) * spacing       # 2 Kacheln pro Loop -> nahtlos
        y = HOR + 90 / z * 1.0
        if y > H: continue
        g = int(min(90, 25 + 60 / z))
        d.line([(0, y * S), (W * S, y * S)], fill=g, width=S)
    img = img.resize((W, H), Image.LANCZOS)
    a = np.asarray(img, np.float32) / 255
    # nach hinten ausblenden
    yy = np.arange(H)[:, None]
    fade = np.clip((yy - HOR) / 70, 0, 1)
    return a * fade

# ---------------------------------------------------------------- App-Logo links (void/assets/icons, ohne hellen Rand)
LX, LY, LS = 100, 80, 200                      # links oben, Kantenlänge
_icon = Image.open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "void", "assets", "icons",
                                "black-universal-1024.png")).convert("RGBA")
LOGO = _icon.crop((72, 72, 1024 - 72, 1024 - 72)).resize((LS, LS), Image.LANCZOS)
_m = Image.new("L", (LS, LS), 0)
ImageDraw.Draw(_m).rounded_rectangle((0, 0, LS - 1, LS - 1), radius=int(LS * 0.2), fill=255)
LOGO.putalpha(_m)

def draw_logo(img, t):
    """Goldener Schein (atmet einmal pro Loop), dünner Goldrand, dann die Kachel."""
    cx, cy = LX + LS // 2, LY + LS // 2
    glow = Image.new("L", (W, H), 0)
    ImageDraw.Draw(glow).ellipse((cx - 150, cy - 150, cx + 150, cy + 150), fill=int(62 + 18 * math.sin(2 * math.pi * t)))
    glow = np.asarray(glow.filter(ImageFilter.GaussianBlur(45)), np.float32)[..., None] / 255
    arr = np.asarray(img, np.float32)
    arr = arr * (1 - glow) + np.array(GOLD, np.float32) * glow
    img = Image.fromarray(arr.clip(0, 255).astype(np.uint8))
    edge = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(edge).rounded_rectangle((LX - 2, LY - 2, LX + LS + 1, LY + LS + 1), radius=int(LS * 0.2) + 2,
                                           outline=GOLD + (150,), width=2)
    img = Image.alpha_composite(img.convert("RGBA"), edge)
    img.alpha_composite(LOGO, (LX, LY))
    return img.convert("RGB")

yy_, xx_ = np.mgrid[0:H, 0:W]
_obj = np.exp(-(((xx_ - 845) / 150) ** 2 + ((yy_ - 182) / 150) ** 2))
_term = np.exp(-(((xx_ - 540) / 190) ** 2 + ((yy_ - 160) / 85) ** 2) ** 2)
_logo = np.exp(-(((xx_ - (LX + LS / 2)) / 150) ** 2 + ((yy_ - (LY + LS / 2)) / 150) ** 2))
RAIN_MASK = np.clip(1 - 0.95 * _obj - 0.8 * _term - 0.6 * _logo, 0.05, 1) * 0.75
scan = np.ones((H, 1), np.float32); scan[::2] = 0.94
vig_x = np.linspace(-1, 1, W)[None, :]; vig_y = np.linspace(-1, 1, H)[:, None]
vig = np.clip(1.2 - 0.25 * (vig_x**2 + vig_y**2), 0, 1)

for f in range(N):
    t = f / N
    img = Image.new("RGB", (W, H), (0, 0, 0))
    d = ImageDraw.Draw(img)

    # Hex-Regen
    for c, speed, chars, grey in rain:
        off = (t * speed * rows_tile * CH)
        for r in range(-1, int(H / CH) + 1):
            y = r * CH + (off % CH)
            idx = (r - int(off // CH)) % rows_tile
            ch = chars[idx]
            if ch != " ":
                d.text((c * CW, y), ch, font=f_cell, fill=(grey, grey, grey + 2))

    # Boden
    fl = floor_layer(t)
    arr = np.asarray(img, np.float32) * RAIN_MASK[..., None] + 6
    arr = np.maximum(arr, (fl * 255)[..., None] * np.array([0.9, 0.9, 0.95]))
    img = Image.fromarray(arr.clip(0, 255).astype(np.uint8))
    d = ImageDraw.Draw(img)

    # 3D-ASCII-Objekt
    lum = render_object(t)
    orng = random.Random(f * 31 + 5)
    for j in range(orr):
        for i in range(oc):
            l = lum[j, i]
            if l < 0:
                continue
            ch = RAMP[min(len(RAMP) - 1, 1 + int(l * (len(RAMP) - 1)))]
            if f in GLITCH and orng.random() < 0.12:
                ch = orng.choice("01")
            g = int(80 + 175 * l)
            col = (g, g, g)
            if l > 0.93 and orng.random() < 0.15:
                col = GOLD
            d.text((OX0 + i * CW, OY0 + j * CH), ch, font=f_cell, fill=col)

    # Terminal
    draw_terminal(d, f)

    # Deko: Kanji + Tags
    d.text((965, 300), "開発", font=f_jp, fill=(255, 255, 255), anchor="ra")
    d.text((970, 22), "void code  //  build " + f"{(0x3fa9 + f * 0) :04x}", font=f_small, fill=(175, 175, 175), anchor="ra")
    d.text((405, 270), "> same engine. different void.", font=f_small, fill=(165, 165, 165))

    img = draw_logo(img, t)
    arr = np.asarray(img, np.float32)

    # Glitch
    if f in GLITCH:
        for (y0, hh, dx, inv) in glitch_params[f]:
            band = arr[y0:y0 + hh]
            band = np.roll(band, dx, axis=1)
            if inv:
                band = 255 - band * 0.85
            arr[y0:y0 + hh] = band
        # Kanal-Versatz (subtil)
        arr[..., 0] = np.roll(arr[..., 0], 3, axis=1)
        arr[..., 2] = np.roll(arr[..., 2], -3, axis=1)

    # Bloom: helle Pixel leuchten
    bright = np.clip(arr - 140, 0, None)
    bl = Image.fromarray(bright.clip(0, 255).astype(np.uint8))
    b1 = np.asarray(bl.filter(ImageFilter.GaussianBlur(3)), np.float32)
    b2 = np.asarray(bl.filter(ImageFilter.GaussianBlur(9)), np.float32)
    arr = arr + 0.9 * b1 + 0.7 * b2
    arr = arr * scan[..., None] * vig[..., None]
    Image.fromarray(arr.clip(0, 255).astype(np.uint8)).save(os.path.join(OUT, f"f{f:03d}.png"))

print("frames done")
