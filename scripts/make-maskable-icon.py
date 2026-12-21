"""Build pwa-maskable-512.png: full-bleed pine tile, guitar glyph inside the 80% safe zone."""
from collections import Counter
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'public' / 'pwa-512.png'
OUT = ROOT / 'public' / 'pwa-maskable-512.png'
SIZE = 512
SAFE_RADIUS = SIZE * 0.4  # maskable safe zone = inner 80% circle
DIST_THRESHOLD = 40  # color distance from background that counts as "glyph"

src = Image.open(SRC).convert('RGBA')
px = src.load()

# 1) background = dominant opaque color (deep pine)
counts = Counter()
for y in range(SIZE):
    for x in range(SIZE):
        r, g, b, a = px[x, y]
        if a > 128:
            counts[(r, g, b)] += 1
bg_rgb = counts.most_common(1)[0][0]
print(f'dominant background: {bg_rgb}')


def is_glyph(p):
    r, g, b, a = p
    if a <= 128:
        return False
    return ((r - bg_rgb[0]) ** 2 + (g - bg_rgb[1]) ** 2 + (b - bg_rgb[2]) ** 2) ** 0.5 > DIST_THRESHOLD


# 2) glyph bbox via color distance
xs = [x for y in range(SIZE) for x in range(SIZE) if is_glyph(px[x, y])]
ys = [y for y in range(SIZE) for x in range(SIZE) if is_glyph(px[x, y])]
bbox = (min(xs), min(ys), max(xs), max(ys))
gw, gh = bbox[2] - bbox[0] + 1, bbox[3] - bbox[1] + 1
print(f'glyph bbox: {bbox}  size: {gw}x{gh}')

# 3) extract glyph with its alpha, scale into the safe zone with margin, re-center
glyph = src.crop((bbox[0], bbox[1], bbox[2] + 1, bbox[3] + 1))
scale = min(1.0, (SAFE_RADIUS * 2 * 0.92) / max(gw, gh))
if scale < 1.0:
    nw, nh = round(gw * scale), round(gh * scale)
    glyph = glyph.resize((nw, nh), Image.LANCZOS)
    print(f'scaled glyph to {nw}x{nh} (factor {scale:.3f})')

tile = Image.new('RGBA', (SIZE, SIZE), (*bg_rgb, 255))  # full-bleed, no transparent corners
tile.alpha_composite(glyph, ((SIZE - glyph.width) // 2, (SIZE - glyph.height) // 2))

# 4) verify: every glyph pixel must sit inside the safe circle
tp = tile.load()
worst = max(
    ((x - SIZE / 2) ** 2 + (y - SIZE / 2) ** 2) ** 0.5
    for y in range(SIZE)
    for x in range(SIZE)
    if is_glyph(tp[x, y])
)
print(f'farthest glyph pixel from center: {worst:.1f}px (safe radius {SAFE_RADIUS:.1f}px)')
assert worst <= SAFE_RADIUS, 'glyph escapes the maskable safe zone'

tile.save(OUT)
print(f'saved {OUT} {Image.open(OUT).size}')
