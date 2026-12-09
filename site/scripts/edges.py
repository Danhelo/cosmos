# Hard-edge check: fails a frame when an adjacent pair of rows jumps by more than 6/255 in the tint
# metric over 90% of the row's width. Usage: python3 scripts/edges.py <dir> red|blue
import sys, glob, numpy as np
from PIL import Image

d, tint = sys.argv[1], sys.argv[2]
bad = 0
worst = (0, None, None)
for f in sorted(glob.glob(d + "/*.png")):
    a = np.asarray(Image.open(f).convert("RGB")).astype(np.int32)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    m = r - (g + b) // 2 if tint == "red" else b - (r + g) // 2
    jump = np.abs(np.diff(m, axis=0)) > 6
    frac = jump.mean(axis=1)
    i = int(frac.argmax())
    if frac[i] > worst[0]:
        worst = (float(frac[i]), f, i)
    if frac[i] >= 0.9:
        bad += 1
        print("EDGE", f, "row", i, "frac", round(float(frac[i]), 3))
print(
    f"{tint}: {len(glob.glob(d + '/*.png'))} frames, {bad} with a hard edge; worst frac {worst[0]:.3f} at {worst[1]} row {worst[2]}"
)
