#!/usr/bin/env python3
"""Offline port of src/lib/alphaCutout.ts cutoutUniformBackground:
corner-sample bg color -> edge flood fill (tolerance 34) -> alpha feather 0.35-1.0.
Usage: python3 scripts/cutout_uniform_bg.py <in.png> <out.png> [tolerance]
"""
import sys
from collections import deque
from PIL import Image

def color_distance(px, bg):
    return max(abs(px[0] - bg[0]), abs(px[1] - bg[1]), abs(px[2] - bg[2]))

def main():
    src, dst = sys.argv[1], sys.argv[2]
    tolerance = int(sys.argv[3]) if len(sys.argv) > 3 else 34
    im = Image.open(src).convert('RGBA')
    w, h = im.size
    px = im.load()
    corners = [px[2, 2], px[w - 3, 2], px[2, h - 3], px[w - 3, h - 3]]
    bg = tuple(sum(c[i] for c in corners) // 4 for i in range(3))
    is_bg = bytearray(w * h)
    q = deque()

    def try_push(x, y):
        if 0 <= x < w and 0 <= y < h:
            i = y * w + x
            if not is_bg[i] and color_distance(px[x, y], bg) <= tolerance:
                is_bg[i] = 1
                q.append(i)

    for x in range(w):
        try_push(x, 0); try_push(x, h - 1)
    for y in range(h):
        try_push(0, y); try_push(w - 1, y)
    while q:
        i = q.popleft()
        x, y = i % w, i // w
        try_push(x - 1, y); try_push(x + 1, y); try_push(x, y - 1); try_push(x, y + 1)

    out = Image.new('RGBA', (w, h))
    opx = out.load()
    for y in range(h):
        for x in range(w):
            i = y * w + x
            r, g, b, a = px[x, y]
            if is_bg[i]:
                opx[x, y] = (r, g, b, 0)
                continue
            touches = ((x > 0 and is_bg[i - 1]) or (x < w - 1 and is_bg[i + 1])
                       or (y > 0 and is_bg[i - w]) or (y < h - 1 and is_bg[i + w]))
            if touches:
                ramp = min(1.0, color_distance((r, g, b), bg) / (tolerance * 2))
                a = round(a * (0.35 + 0.65 * ramp))
            opx[x, y] = (r, g, b, a)
    out.save(dst)
    alpha = out.getchannel('A')
    lo, hi = alpha.getextrema()
    total = w * h
    transparent = sum(1 for v in alpha.getdata() if v == 0)
    print(f"{dst}: {w}x{h} alpha=({lo},{hi}) transparent={transparent * 100 // total}%")

if __name__ == '__main__':
    main()
