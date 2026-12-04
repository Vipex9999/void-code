"""Social preview for GitHub (Settings → General → Social preview): 1280x640 PNG from the README banner.
Output: assets/social-preview.jpg. Upload it by hand; GitHub has no API for it.
JPEG, because WhatsApp only shows the large preview card for images well under 300 KB (the PNG had 533 KB).
"""
import os
from PIL import Image, ImageDraw, ImageFont, ImageSequence

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
W, H = 1280, 640
GOLD = (255, 200, 90)
GREY = (150, 150, 150)
F = "C:/Windows/Fonts/"


def font(size, bold=False):
    f = ImageFont.truetype(F + "CascadiaMono.ttf", size)
    if bold:
        try:
            f.set_variation_by_name("Bold")
        except Exception:
            f = ImageFont.truetype(F + "consolab.ttf", size)
    return f


anim = Image.open(os.path.join(ROOT, "assets", "banner.webp"))
frames = [f.convert("RGB") for f in ImageSequence.Iterator(anim)]
banner = frames[82]  # terminal text complete, no glitch
banner = banner.resize((W, round(banner.height * W / banner.width)), Image.LANCZOS)

img = Image.new("RGB", (W, H), (0, 0, 0))
img.paste(banner, (0, 0))
d = ImageDraw.Draw(img)
top = banner.height
d.line([(0, top), (W, top)], fill=(40, 40, 40), width=2)

title, f_title = "Void Code", font(64, bold=True)
tag, f_tag = "T3 Code with extras.", font(26)
line, f_line = "Extensions  ·  Token Optimizer for Claude Code  ·  synced with every T3 release  ·  Windows", font(20)

y = top + 34
d.text((64, y), title, font=f_title, fill=GOLD)
d.text((64 + f_title.getlength(title) + 28, y + 30), tag, font=f_tag, fill=(220, 220, 220))
d.text((64, y + 96), line, font=f_line, fill=GREY)

out = os.path.join(ROOT, "assets", "social-preview.jpg")
img.save(out, quality=90, optimize=True, progressive=True)
print(out, img.size, os.path.getsize(out) // 1024, "KB")
