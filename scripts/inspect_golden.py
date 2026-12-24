"""Inspect rendered frame geometry (used during golden calibration)."""
from PIL import Image
import numpy as np
import sys
import os


def inspect(name):
    if not os.path.exists(name):
        print('MISSING', name)
        return
    im = Image.open(name).convert('RGB')
    a = np.asarray(im)
    h, w, _ = a.shape
    print(name, w, h)
    y0 = int(h * 0.88)
    sub = a[y0:, :, :]
    mask = sub.min(axis=2) > 140
    ys, xs = np.where(mask)
    if len(xs):
        print('  text bbox x', xs.min(), xs.max(), 'y', ys.min() + y0, ys.max() + y0,
              'center', ((xs.min() + xs.max()) / 2, (ys.min() + ys.max() + 2 * y0) / 2),
              'size', xs.max() - xs.min() + 1, ys.max() - ys.min() + 1)
    mid = a[:, w // 2, :]
    nz = np.where(mid.max(axis=1) > 12)[0]
    print('  middle col nonblack first/last', nz.min() if len(nz) else None, nz.max() if len(nz) else None)
    print('  top-left', a[0, 0].tolist(), 'center', a[h // 2, w // 2].tolist())
    # corners/edges checks
    print('  bar samples', a[10, w // 2].tolist(), a[int(h * 0.1), 10].tolist(), a[h - 10, 10].tolist())


for p in sys.argv[1:]:
    inspect(p)
