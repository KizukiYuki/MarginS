"""Verify MarginS icon outputs after packaging (run from repo root).

Checks:
  1. Generated PNGs/ICO frames/frontend icon match the procedural master.
  2. target/release/margins.exe and the NSIS setup EXE expose the same icon
     at 32/48/128/256 px (extracted via Windows PrivateExtractIcons API and
     compared pixel-by-pixel with the master).

Exit code is non-zero when any check fails, naming the stale artifact.
"""
import ctypes
import glob
import os
import sys
from ctypes import wintypes
from PIL import Image, ImageChops, ImageStat

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)
import make_icons  # noqa: E402

ROOT = make_icons.ROOT
EXE_PATH = os.path.join(ROOT, "target", "release", "margins.exe")
INSTALLER_DIR = os.path.join(ROOT, "target", "release", "bundle", "nsis")
CHECK_SIZES = [32, 48, 128, 256]
# Mean absolute channel difference and fraction of clearly different pixels.
MAX_MAE = 10.0
MAX_BAD_FRACTION = 0.06


def _diff_metrics(a: Image.Image, b: Image.Image) -> tuple[float, float]:
    a = a.convert("RGBA")
    b = b.convert("RGBA")
    if a.size != b.size:
        b = b.resize(a.size, Image.LANCZOS)
    diff = ImageChops.difference(a, b)
    stat = ImageStat.Stat(diff)
    mae = sum(stat.mean) / 4.0
    # fraction of pixels whose max channel delta exceeds 48
    extrema = diff.getextrema()
    max_delta = max(hi for _, hi in extrema)
    bad = 0
    total = a.size[0] * a.size[1]
    if max_delta > 48:
        px = diff.load()
        w, h = diff.size
        for y in range(h):
            for x in range(w):
                r, g, bl, al = px[x, y]
                if max(r, g, bl, al) > 48:
                    bad += 1
    return mae, bad / max(1, total)


def check_generated_files() -> list[str]:
    errors: list[str] = []
    for size, path in make_icons.PNG_TARGETS:
        rel = os.path.relpath(path, ROOT)
        if not os.path.exists(path):
            errors.append(f"缺少图标文件 {rel}（请先运行 npm run icons）")
            continue
        im = Image.open(path)
        if im.size != (size, size):
            errors.append(f"{rel} 尺寸为 {im.size}，应为 {(size, size)}")
            continue
        master = make_icons.render_icon(size)
        mae, bad = _diff_metrics(im, master)
        if mae > 0.01 or bad > 0:
            errors.append(f"{rel} 与母版不一致（MAE={mae:.2f}, 差异像素={bad:.1%}）")
    # Front-end icon must equal the 512 px tauri icon.
    front = os.path.join(ROOT, "apps", "desktop", "src", "assets", "icon.png")
    tauri_icon = os.path.join(ROOT, "apps", "desktop", "src-tauri", "icons", "icon.png")
    if os.path.exists(front) and os.path.exists(tauri_icon):
        if ImageChops.difference(Image.open(front).convert("RGBA"), Image.open(tauri_icon).convert("RGBA")).getbbox():
            errors.append("前端 src/assets/icon.png 与 src-tauri/icons/icon.png 不一致")

    ico_path = make_icons.ICO_PATH
    if not os.path.exists(ico_path):
        errors.append("缺少 icons/icon.ico（请先运行 npm run icons）")
    else:
        ico = Image.open(ico_path)
        sizes = sorted(ico.ico.sizes())
        expected = [(s, s) for s in make_icons.ICO_SIZES]
        if sizes != expected:
            errors.append(f"icon.ico 帧清单为 {sizes}，应为 {expected}")
        for s in make_icons.ICO_SIZES:
            try:
                frame = ico.ico.getimage((s, s))
            except Exception as exc:  # noqa: BLE001
                errors.append(f"icon.ico 无法读取 {s}px 帧：{exc}")
                continue
            mae, bad = _diff_metrics(frame, make_icons.render_icon(s))
            if mae > 0.5 or bad > 0:
                errors.append(f"icon.ico {s}px 帧与母版不一致（MAE={mae:.2f}, 差异像素={bad:.1%}）")
    return errors


# ---------------------------------------------------------------------------
# Windows icon extraction
# ---------------------------------------------------------------------------
user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)

HANDLE = ctypes.c_void_p
DIB_RGB_COLORS = 0
BI_RGB = 0


class ICONINFO(ctypes.Structure):
    _fields_ = [
        ("fIcon", wintypes.BOOL),
        ("xHotspot", wintypes.DWORD),
        ("yHotspot", wintypes.DWORD),
        ("hbmMask", HANDLE),
        ("hbmColor", HANDLE),
    ]


class BITMAP(ctypes.Structure):
    _fields_ = [
        ("bmType", wintypes.LONG),
        ("bmWidth", wintypes.LONG),
        ("bmHeight", wintypes.LONG),
        ("bmWidthBytes", wintypes.LONG),
        ("bmPlanes", wintypes.WORD),
        ("bmBitsPixel", wintypes.WORD),
        ("bmBits", HANDLE),
    ]


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", wintypes.LONG),
        ("biHeight", wintypes.LONG),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


user32.PrivateExtractIconsW.argtypes = [
    wintypes.LPCWSTR,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.POINTER(HANDLE),
    ctypes.POINTER(wintypes.UINT),
    wintypes.UINT,
    wintypes.UINT,
]
user32.PrivateExtractIconsW.restype = wintypes.UINT
user32.GetIconInfo.argtypes = [HANDLE, ctypes.POINTER(ICONINFO)]
user32.GetIconInfo.restype = wintypes.BOOL
user32.GetDC.argtypes = [HANDLE]
user32.GetDC.restype = HANDLE
user32.ReleaseDC.argtypes = [HANDLE, HANDLE]
user32.DestroyIcon.argtypes = [HANDLE]
gdi32.GetObjectW.argtypes = [HANDLE, ctypes.c_int, ctypes.c_void_p]
gdi32.GetObjectW.restype = ctypes.c_int
gdi32.GetDIBits.argtypes = [
    HANDLE,
    HANDLE,
    wintypes.UINT,
    wintypes.UINT,
    ctypes.c_void_p,
    ctypes.c_void_p,
    wintypes.UINT,
]
gdi32.GetDIBits.restype = ctypes.c_int
gdi32.DeleteObject.argtypes = [HANDLE]


def _hicon_to_image(hicon: int, size: int) -> Image.Image:
    info = ICONINFO()
    if not user32.GetIconInfo(hicon, ctypes.byref(info)):
        raise OSError("GetIconInfo failed")
    try:
        bm = BITMAP()
        if not gdi32.GetObjectW(info.hbmColor, ctypes.sizeof(bm), ctypes.byref(bm)):
            raise OSError("GetObjectW(hbmColor) failed")
        w, h = int(bm.bmWidth), int(bm.bmHeight)
        if w <= 0 or h <= 0:
            raise OSError("invalid icon bitmap size")
        bih = BITMAPINFOHEADER()
        bih.biSize = ctypes.sizeof(BITMAPINFOHEADER)
        bih.biWidth = w
        bih.biHeight = -h  # top-down
        bih.biPlanes = 1
        bih.biBitCount = 32
        bih.biCompression = BI_RGB
        buf = ctypes.create_string_buffer(w * h * 4)
        hdc = user32.GetDC(None)
        try:
            got = gdi32.GetDIBits(hdc, info.hbmColor, 0, h, buf, ctypes.byref(bih), DIB_RGB_COLORS)
            if got == 0:
                raise OSError("GetDIBits(hbmColor) failed")
            raw = bytearray(buf.raw)
            has_alpha = any(raw[i] != 0 for i in range(3, len(raw), 4))
            if not has_alpha:
                # Fallback for legacy icon resources without alpha: use the
                # 1-bit AND mask (1 = transparent).
                mbih = BITMAPINFOHEADER()
                mbih.biSize = ctypes.sizeof(BITMAPINFOHEADER)
                mbih.biWidth = w
                mbih.biHeight = -h
                mbih.biPlanes = 1
                mbih.biBitCount = 1
                mbih.biCompression = BI_RGB
                row_bytes = ((w + 31) // 32) * 4
                mbuf = ctypes.create_string_buffer(row_bytes * h)
                mgot = gdi32.GetDIBits(hdc, info.hbmMask, 0, h, mbuf, ctypes.byref(mbih), DIB_RGB_COLORS)
                if mgot:
                    mask = mbuf.raw
                    for y in range(h):
                        for x in range(w):
                            bit = (mask[y * row_bytes + (x // 8)] >> (7 - (x % 8))) & 1
                            raw[(y * w + x) * 4 + 3] = 0 if bit else 255
                else:
                    for i in range(3, len(raw), 4):
                        raw[i] = 255
        finally:
            user32.ReleaseDC(None, hdc)
        rgba = bytearray(w * h * 4)
        for i in range(0, w * h * 4, 4):
            b, g, r, a = raw[i], raw[i + 1], raw[i + 2], raw[i + 3]
            rgba[i] = r
            rgba[i + 1] = g
            rgba[i + 2] = b
            rgba[i + 3] = a
        img = Image.frombuffer("RGBA", (w, h), bytes(rgba), "raw", "RGBA", 0, 1)
        if img.size != (size, size):
            img = img.resize((size, size), Image.LANCZOS)
        return img
    finally:
        for hbm in (info.hbmMask, info.hbmColor):
            if hbm:
                gdi32.DeleteObject(hbm)


def extract_icon(path: str, size: int) -> Image.Image:
    hicon = HANDLE()
    icon_id = wintypes.UINT()
    count = user32.PrivateExtractIconsW(path, 0, size, size, ctypes.byref(hicon), ctypes.byref(icon_id), 1, 0)
    if count == 0 or not hicon.value:
        raise OSError(f"PrivateExtractIconsW 无法从 {path} 提取 {size}px 图标")
    try:
        return _hicon_to_image(hicon.value, size)
    finally:
        user32.DestroyIcon(hicon)


def check_artifact(label: str, path: str) -> list[str]:
    errors: list[str] = []
    if not os.path.exists(path):
        return [f"找不到 {label}：{os.path.relpath(path, ROOT)}（请先完成 npm run tauri build）"]
    for size in CHECK_SIZES:
        try:
            img = extract_icon(path, size)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{label} 图标提取失败（{size}px）：{exc}")
            continue
        master = make_icons.render_icon(size)
        mae, bad = _diff_metrics(img, master)
        status = "OK" if mae <= MAX_MAE and bad <= MAX_BAD_FRACTION else "MISMATCH"
        print(f"  {label:<18} {size:>3}px  MAE={mae:5.2f}  差异像素={bad:5.1%}  {status}")
        if status == "MISMATCH":
            errors.append(
                f"{label} 的 {size}px 图标与母版不一致（MAE={mae:.2f}, 差异像素={bad:.1%}）"
                "——请重新执行 npm run tauri build 更新 EXE/安装包"
            )
    return errors


def main() -> int:
    print("== 1. 生成文件与母版 ==")
    errors = check_generated_files()
    if errors:
        for e in errors:
            print("  FAIL:", e)
    else:
        print("  OK: 所有 PNG、ICO 帧与前端图标均与母版一致")

    print("== 2. 已构建产物图标 ==")
    errors += check_artifact("margins.exe", EXE_PATH)
    installers = sorted(glob.glob(os.path.join(INSTALLER_DIR, "MarginS_*_x64-setup.exe")))
    if not installers:
        errors.append("找不到 NSIS 安装包 target/release/bundle/nsis/MarginS_*_x64-setup.exe")
    else:
        # Verify every matching installer (normally exactly one for the pinned version).
        for installer in installers:
            errors += check_artifact(os.path.basename(installer), installer)

    if errors:
        print("\n图标校验失败：")
        for e in errors:
            print("  -", e)
        return 1
    print("\n图标校验通过：EXE、安装包、窗口/应用内图标与母版一致。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
