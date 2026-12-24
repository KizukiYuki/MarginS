"""Check WCAG contrast of the semantic theme tokens in apps/desktop/src/index.css."""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CSS = os.path.join(ROOT, "apps", "desktop", "src", "index.css")


def parse_tokens(css: str, selector: str) -> dict[str, tuple[int, int, int]]:
    m = re.search(re.escape(selector) + r"\s*\{([^}]*)\}", css, re.S)
    if not m:
        raise SystemExit(f"token block not found: {selector}")
    out: dict[str, tuple[int, int, int]] = {}
    for name, r, g, b in re.findall(r"--([a-z0-9-]+):\s*(\d+)\s+(\d+)\s+(\d+)\s*;", m.group(1)):
        out[name] = (int(r), int(g), int(b))
    return out


def luminance(rgb: tuple[int, int, int]) -> float:
    def f(c: int) -> float:
        c = c / 255.0
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

    r, g, b = rgb
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)


def contrast(a: tuple[int, int, int], b: tuple[int, int, int]) -> float:
    la, lb = luminance(a), luminance(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


def main() -> int:
    with open(CSS, "r", encoding="utf-8") as f:
        css = f.read()
    themes = {
        "dark": parse_tokens(css, ':root,\n[data-theme="dark"]'),
        "light": parse_tokens(css, '[data-theme="light"]'),
    }
    failures: list[str] = []
    for name, t in themes.items():
        checks = []
        for fg in ("strong", "primary", "secondary", "muted", "faint"):
            for bg in ("panel", "app", "raised"):
                checks.append((f"content-{fg} on surface-{bg}", t[f"content-{fg}"], t[f"surface-{bg}"], 4.5))
        checks += [
            ("accent-text on surface-panel", t["accent-text"], t["surface-panel"], 4.5),
            ("on-accent on accent", t["on-accent"], t["accent"], 4.5),
            ("danger on danger-soft", t["danger"], t["danger-soft"], 4.5),
            ("warning on warning-soft", t["warning"], t["warning-soft"], 4.5),
            ("success on success-soft", t["success"], t["success-soft"], 4.5),
            ("info on info-soft", t["info"], t["info-soft"], 4.5),
            ("on-warning on warning-solid", t["on-warning"], t["warning-solid"], 4.5),
        ]
        worst = 99.0
        for label, fg, bg, minimum in checks:
            ratio = contrast(fg, bg)
            worst = min(worst, ratio)
            if ratio < minimum:
                failures.append(f"{name}: {label} = {ratio:.2f}:1 (< {minimum}:1)")
        print(f"{name}: {len(checks)} key pairs checked, lowest contrast {worst:.2f}:1")
    if failures:
        print("contrast failures:")
        for line in failures:
            print("  -", line)
        return 1
    print("contrast check passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
