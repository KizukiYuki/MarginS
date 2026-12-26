"""Build preview.png and .msframe archives for the v2 built-in templates (mat-card, film-line)."""
import json
import os
import zipfile
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
T = os.path.join(ROOT, "templates")
INK = r"C:\Windows\Fonts\Inkfree.ttf"
SANS = r"C:\Windows\Fonts\segoeui.ttf"


def fnt(path, size):
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        return ImageFont.load_default()


def center(draw, w, y, text, font, fill):
    b = draw.textbbox((0, 0), text, font=font)
    draw.text(((w - (b[2] - b[0])) / 2 - b[0], y), text, font=font, fill=fill)


def photo_fill(size):
    w, h = size
    im = Image.new("RGB", size)
    px = im.load()
    for y in range(h):
        t = y / max(1, h - 1)
        for x in range(w):
            s = x / max(1, w - 1)
            r = int(150 + 60 * (1 - t) * s - 30 * t)
            g = int(120 + 40 * s + 10 * (1 - t))
            b = int(85 + 50 * t - 20 * s)
            px[x, y] = (min(255, r), min(255, g), min(255, b))
    return im


def build_mat():
    w, h = 640, 360
    im = Image.new("RGB", (w, h), "#EAE5DA")
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((30, 14, w - 30, h - 44), radius=6, fill="#FAF9F6")
    d.rounded_rectangle((40, 22, w - 40, h - 52), radius=5, fill="#D6D3D1")
    p = photo_fill((w - 86, h - 80))
    mask = Image.new("L", p.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, p.width - 1, p.height - 1), radius=4, fill=255)
    im.paste(p, (43, 24), mask)
    center(d, w, h - 38, "Sony a7RIII    ×    ©Kizuki", fnt(INK, 20), "#44403C")
    im.save(os.path.join(T, "mat-card", "preview.png"))


def build_film():
    w, h = 640, 360
    im = Image.new("RGB", (w, h), "#121211")
    d = ImageDraw.Draw(im)
    d.rectangle((26, 14, w - 26, h - 54), outline="#57534E", width=2)
    d.rectangle((28, 16, w - 28, h - 56), fill=None)
    p = photo_fill((w - 56, h - 72))
    im.paste(p, (26, 14))
    d.rectangle((26, h - 54 - 18, w - 26, h - 54 - 16), fill="#44403C")
    d.rectangle((26, h - 48, 31, h - 43), fill="#A8A29E")
    center(d, w, h - 45, "Sony a7RIII    ×    ©Kizuki", fnt(INK, 18), "#E7E5E4")
    center(d, w, h - 23, "FE 35mm F1.4 GM   ·   2026.12.26", fnt(SANS, 11), "#A8A29E")
    im.save(os.path.join(T, "film-line", "preview.png"))


def pack(tid):
    folder = os.path.join(T, tid)
    with open(os.path.join(folder, "template.json"), "r", encoding="utf-8") as f:
        meta = json.loads(f.read())
    compact = json.dumps(meta, ensure_ascii=False, indent=2).encode("utf-8")
    with open(os.path.join(folder, "template.json"), "wb") as f:
        f.write(compact)
    preview = open(os.path.join(folder, "preview.png"), "rb").read()
    out = os.path.join(T, f"{tid}.msframe")
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("template.json", compact)
        z.writestr("preview.png", preview)
    print("packed", out)


if __name__ == "__main__":
    build_mat()
    build_film()
    pack("mat-card")
    pack("film-line")
