"""Capture a top-level Windows window by title using PrintWindow so that
occluding windows or a fullscreen game do not break UI verification.
Usage: python scripts/screenshot_window.py "MarginS" test-output/ui.png
"""
import ctypes
import sys
from ctypes import wintypes
from PIL import Image

title = sys.argv[1] if len(sys.argv) > 1 else "MarginS"
out = sys.argv[2] if len(sys.argv) > 2 else "test-output/ui.png"

try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    pass

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
hwnd = user32.FindWindowW(None, title)
if not hwnd:
    print("window not found:", title)
    sys.exit(1)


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


rect = wintypes.RECT()
user32.GetWindowRect(hwnd, ctypes.byref(rect))
w = rect.right - rect.left
h = rect.bottom - rect.top
if w <= 0 or h <= 0:
    print("invalid window rect", rect)
    sys.exit(1)

hwnd_dc = user32.GetWindowDC(hwnd)
mfc_dc = gdi32.CreateCompatibleDC(hwnd_dc)
bmp = gdi32.CreateCompatibleBitmap(hwnd_dc, w, h)
gdi32.SelectObject(mfc_dc, bmp)
# PW_RENDERFULLCONTENT = 2 (supported by Chromium/WebView2 for offscreen capture)
result = user32.PrintWindow(hwnd, mfc_dc, 2)

bi = BITMAPINFOHEADER()
bi.biSize = ctypes.sizeof(BITMAPINFOHEADER)
bi.biWidth = w
bi.biHeight = -h  # top-down
bi.biPlanes = 1
bi.biBitCount = 32
bi.biCompression = 0
buf = ctypes.create_string_buffer(w * h * 4)
lines = gdi32.GetDIBits(mfc_dc, bmp, 0, h, buf, ctypes.byref(bi), 0)
img = Image.frombuffer("RGB", (w, h), buf, "raw", "BGRX", 0, 1).copy()
gdi32.DeleteObject(bmp)
gdi32.DeleteDC(mfc_dc)
user32.ReleaseDC(hwnd, hwnd_dc)
img.save(out)
print("saved", out, (w, h), "PrintWindow:", result, "lines:", lines)
