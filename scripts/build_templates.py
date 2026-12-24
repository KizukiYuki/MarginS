"""Generate preview.png and pack built-in .msframe archives.

Usage: python scripts/build_templates.py
The source of truth for the three built-in templates is
templates/<id>/template.json. Outputs:
  templates/<id>/preview.png
  templates/<id>.msframe
"""
import io
import os
import zipfile
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
T = os.path.join(ROOT, "templates")
FONT = r"C:\Windows\Fonts\Inkfree.ttf"


def font(size):
    try:
        return ImageFont.truetype(FONT, size)
    except Exception:
        return ImageFont.load_default()


def gradient(w, h, top, bottom, left=None, right=None):
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        ty = y / max(1, h - 1)
        for x in range(w):
            tx = x / max(1, w - 1)
            a = tuple(int(top[i] * (1 - ty) + bottom[i] * ty) for i in range(3))
            if left is not None and right is not None:
                b = tuple(int(left[i] * (1 - tx) + right[i] * tx) for i in range(3))
                c = tuple((a[i] + b[i]) // 2 for i in range(3))
            else:
                c = a
            px[x, y] = c
    return img


def centered_text(draw, w, y, text, fnt, fill):
    bbox = draw.textbbox((0, 0), text, font=fnt)
    tw = bbox[2] - bbox[0]
    draw.text(((w - tw) / 2, y), text, font=fnt, fill=fill)


def make_previews():
    W, H = 640, 360
    # blur-frame
    bg = gradient(W, H, (70, 105, 70), (60, 70, 55), (90, 70, 65), (45, 65, 80))
    bg = bg.filter(ImageFilter.GaussianBlur(14))
    img = bg.copy()
    d = ImageDraw.Draw(img)
    photo = gradient(560, 240, (160, 140, 90), (75, 90, 70), (180, 120, 90), (60, 70, 95))
    img.paste(photo, (40, 24))
    centered_text(d, W, 303, "Sony a7RIII    ×    ©Kizuki", font(22), (255, 255, 255))
    img.save(os.path.join(T, "blur-frame", "preview.png"))

    # white-paper
    img = Image.new("RGB", (W, H), (255, 255, 255))
    d = ImageDraw.Draw(img)
    photo = gradient(560, 240, (180, 160, 110), (80, 95, 75), (190, 130, 95), (65, 75, 100))
    img.paste(photo, (40, 22))
    centered_text(d, W, 300, "Sony a7RIII    ×    ©Kizuki", font(21), (17, 17, 17))
    img.save(os.path.join(T, "white-paper", "preview.png"))

    # cinema-black
    img = Image.new("RGB", (W, H), (0, 0, 0))
    d = ImageDraw.Draw(img)
    photo = gradient(W, 203, (190, 125, 75), (40, 60, 95), (220, 170, 100), (50, 55, 85))
    img.paste(photo, (0, 44))
    bar_center_y = 44 + 203 + (H - 44 - 203) / 2
    centered_text(d, W, int(bar_center_y - 13), "Sony a7RIII    ×    ©Kizuki", font(23), (255, 255, 255))
    img.save(os.path.join(T, "cinema-black", "preview.png"))


def build_msframe(tid):
    folder = os.path.join(T, tid)
    out = os.path.join(T, f"{tid}.msframe")
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.write(os.path.join(folder, "template.json"), "template.json")
        z.write(os.path.join(folder, "preview.png"), "preview.png")
    print("packed", out, os.path.getsize(out), "bytes")


if __name__ == "__main__":
    make_previews()
    for tid in ("blur-frame", "white-paper", "cinema-black"):
        build_msframe(tid)
