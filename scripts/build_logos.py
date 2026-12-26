"""Generate simple monochrome brand indicator wordmarks for the `image` logo layer.

Trademarks belong to their respective owners; these simplified wordmarks are used
solely to indicate camera equipment metadata and can be disabled in settings.
Outputs white RGBA PNGs (alpha carries the glyph shape, tinted by the renderer).
"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "crates", "margin-render", "assets", "logos")
os.makedirs(OUT, exist_ok=True)

ARIAL_BD = r"C:\Windows\Fonts\arialbd.ttf"
SEGOE_BD = r"C:\Windows\Fonts\segoeuib.ttf"
GEORGIA_BD = r"C:\Windows\Fonts\georgiab.ttf"

SPECS = [
    ("sony", "SONY", GEORGIA_BD, 112, 6),
    ("canon", "Canon", SEGOE_BD, 108, 1),
    ("nikon", "Nikon", ARIAL_BD, 108, 2),
    ("fujifilm", "FUJIFILM", ARIAL_BD, 96, 3),
    ("leica", "Leica", GEORGIA_BD, 96, 1),
    ("panasonic", "Panasonic", ARIAL_BD, 96, 0),
    ("om-system", "OM SYSTEM", ARIAL_BD, 92, 3),
    ("ricoh", "RICOH", ARIAL_BD, 108, 4),
    ("hasselblad", "HASSELBLAD", ARIAL_BD, 86, 3),
    ("dji", "DJI", ARIAL_BD, 120, 2),
]


def render_wordmark(key, text, font_path, size, tracking):
    fnt = ImageFont.truetype(font_path, size)
    canvas = Image.new("RGBA", (1800, 360), (255, 255, 255, 0))
    draw = ImageDraw.Draw(canvas)
    x = 40.0
    y = 70.0
    if key == "leica":
        # Simplified circular badge with text inside, monochrome for tinting.
        ring = Image.new("RGBA", (380, 380), (0, 0, 0, 0))
        rd = ImageDraw.Draw(ring)
        rd.ellipse((10, 10, 370, 370), outline=(255, 255, 255, 255), width=12)
        tb = rd.textbbox((0, 0), text, font=ImageFont.truetype(font_path, 84))
        tw, th = tb[2] - tb[0], tb[3] - tb[1]
        rd.text(((380 - tw) / 2 - tb[0], (380 - th) / 2 - tb[1]), text, font=ImageFont.truetype(font_path, 84), fill=(255, 255, 255, 255))
        bbox = ring.getbbox()
        crop = ring.crop(bbox)
        crop.save(os.path.join(OUT, f"{key}.png"))
        return crop.size
    for ch in text:
        draw.text((x, y), ch, font=fnt, fill=(255, 255, 255, 255))
        adv = draw.textlength(ch, font=fnt)
        x += adv + tracking
    bbox = canvas.getbbox()
    pad = 6
    box = (max(0, bbox[0] - pad), max(0, bbox[1] - pad), min(canvas.width, bbox[2] + pad), min(canvas.height, bbox[3] + pad))
    crop = canvas.crop(box)
    crop.save(os.path.join(OUT, f"{key}.png"))
    return crop.size


def main():
    for key, text, fp, size, tracking in SPECS:
        w, h = render_wordmark(key, text, fp, size, tracking)
        print(f"{key}: {w}x{h} ({w / h:.4f})")


if __name__ == "__main__":
    main()
