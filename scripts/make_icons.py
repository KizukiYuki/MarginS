"""Generate every MarginS icon from one procedural master (run from repo root).

Outputs:
  apps/desktop/src-tauri/icons/32x32.png
  apps/desktop/src-tauri/icons/128x128.png
  apps/desktop/src-tauri/icons/128x128@2x.png (256)
  apps/desktop/src-tauri/icons/icon.png (512)
  apps/desktop/src-tauri/icons/icon.ico (16/24/32/48/64/128/256 frames)
  apps/desktop/src/assets/icon.png (512, in-app logo/splash/top bar)

Never hand-edit one PNG/ICO: change this generator (the single icon source)
and run `npm run icons` (or `python scripts/make_icons.py`).
"""
import os
import struct
from functools import lru_cache
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TAURI_ICONS = os.path.join(ROOT, "apps", "desktop", "src-tauri", "icons")
FRONTEND_ASSETS = os.path.join(ROOT, "apps", "desktop", "src", "assets")

PNG_TARGETS = [
    (32, os.path.join(TAURI_ICONS, "32x32.png")),
    (128, os.path.join(TAURI_ICONS, "128x128.png")),
    (256, os.path.join(TAURI_ICONS, "128x128@2x.png")),
    (512, os.path.join(TAURI_ICONS, "icon.png")),
    (512, os.path.join(FRONTEND_ASSETS, "icon.png")),
]
ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
ICO_PATH = os.path.join(TAURI_ICONS, "icon.ico")


@lru_cache(maxsize=None)
def render_icon(size: int) -> Image.Image:
    """Render the MarginS master icon at a square pixel size (RGBA)."""
    # Small frames are drawn supersampled at 8x and simplified so 16/24 px
    # stay crisp instead of turning into blurry downscales of the 256 px art.
    small = size <= 24
    scale = 8 if small else 4
    S = size * scale
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # rounded background
    r = int(S * 0.22)
    d.rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=(22, 23, 27, 255))
    if not small:
        # gallery glow (omitted on small sizes to avoid muddy pixels)
        d.ellipse([S * 0.18, S * 0.14, S * 0.82, S * 0.70], fill=(44, 46, 54, 255))
    # white photo frame with wider bottom
    left, top, right = int(S * 0.21), int(S * 0.20), int(S * 0.79)
    bottom = int(S * 0.82)
    d.rounded_rectangle([left, top, right, bottom], radius=int(S * 0.035), fill=(247, 246, 242, 255))
    # inner photo gradient
    px0, py0, px1, py1 = int(S * 0.26), int(S * 0.25), int(S * 0.74), int(S * 0.66)
    w, h = max(1, px1 - px0), max(1, py1 - py0)
    photo = Image.new("RGB", (w, h))
    p = photo.load()
    for y in range(h):
        ty = y / max(1, h - 1)
        for x in range(w):
            tx = x / max(1, w - 1)
            r_ = int(240 * (1 - ty) + 38 * ty)
            g_ = int(150 * (1 - ty) + 72 * ty + 20 * tx)
            b_ = int(92 * (1 - ty) + 110 * ty + 40 * (1 - tx))
            p[x, y] = (max(0, min(255, r_)), max(0, min(255, g_)), max(0, min(255, b_)))
    img.paste(photo, (px0, py0))
    # caption line (skip on the 16 px frame, thicker bar on 24 px)
    if size > 16:
        if small:
            d.rounded_rectangle(
                [int(S * 0.37), int(S * 0.715), int(S * 0.63), int(S * 0.765)],
                radius=int(S * 0.02),
                fill=(30, 30, 34, 255),
            )
        else:
            d.rounded_rectangle(
                [int(S * 0.40), int(S * 0.725), int(S * 0.60), int(S * 0.752)],
                radius=int(S * 0.012),
                fill=(30, 30, 34, 255),
            )
    return img.resize((size, size), Image.LANCZOS)


def _ico_frame_bytes(image: Image.Image) -> bytes:
    """Encode one RGBA frame as a 32-bit BMP DIB (with AND mask) for ICO."""
    rgba = image.convert("RGBA")
    w, h = rgba.size
    pixels = rgba.load()
    header = struct.pack(
        "<IIIHHIIIIII",
        40,  # biSize
        w,
        h * 2,  # XOR + AND masks
        1,  # biPlanes
        32,  # biBitCount
        0,  # BI_RGB
        w * h * 4,
        0,
        0,
        0,
        0,
    )
    xor = bytearray(w * h * 4)
    mask_row_bytes = ((w + 31) // 32) * 4
    mask = bytearray(mask_row_bytes * h)
    for y in range(h):
        src_y = h - 1 - y  # bottom-up
        row_off = y * w * 4
        mask_off = y * mask_row_bytes
        for x in range(w):
            r, g, b, a = pixels[x, src_y]
            o = row_off + x * 4
            xor[o] = b
            xor[o + 1] = g
            xor[o + 2] = r
            xor[o + 3] = a
            if a == 0:
                mask[mask_off + (x // 8)] |= 0x80 >> (x % 8)
    return header + bytes(xor) + bytes(mask)


def write_ico(path: str, images: list[Image.Image]) -> None:
    frames = [_ico_frame_bytes(im) for im in images]
    count = len(images)
    out = bytearray(struct.pack("<HHH", 0, 1, count))
    offset = 6 + 16 * count
    for im, data in zip(images, frames):
        w, h = im.size
        out += struct.pack(
            "<BBBBHHII",
            0 if w >= 256 else w,
            0 if h >= 256 else h,
            0,
            0,
            1,
            32,
            len(data),
            offset,
        )
        offset += len(data)
    for data in frames:
        out += data
    with open(path, "wb") as f:
        f.write(out)


def main() -> None:
    os.makedirs(TAURI_ICONS, exist_ok=True)
    os.makedirs(FRONTEND_ASSETS, exist_ok=True)
    for size, path in PNG_TARGETS:
        render_icon(size).save(path, format="PNG")
    write_ico(ICO_PATH, [render_icon(size) for size in ICO_SIZES])
    print("icons written:")
    for _, path in PNG_TARGETS:
        print(" ", os.path.relpath(path, ROOT))
    print(" ", os.path.relpath(ICO_PATH, ROOT), f"(frames: {ICO_SIZES})")


if __name__ == "__main__":
    main()
