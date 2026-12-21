#!/usr/bin/env python3
"""从一张已审的透明角色母版，确定性生成五张同角色轻微呼吸帧。"""
import sys
from pathlib import Path
from PIL import Image

if len(sys.argv) != 3:
    raise SystemExit('usage: make-skin-gif-frames.py <approved-master.png> <output-dir>')

source = Image.open(sys.argv[1]).convert('RGBA')
if source.getchannel('A').getpixel((0, 0)) > 8:
    raise SystemExit('master must have a transparent background')
out = Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
width, height = source.size

# 同一像素母版绕脚底作 0.3% 的缓慢伸缩，不让生成模型逐帧重画脸与服装。
for phase, scale in enumerate((1.0, 1.003, 1.006, 1.003, 1.0)):
    scaled = source.resize((round(width * (1 + (scale - 1) / 2)), round(height * scale)), Image.Resampling.LANCZOS)
    frame = Image.new('RGBA', source.size, (0, 0, 0, 0))
    frame.alpha_composite(scaled, ((width - scaled.width) // 2, height - scaled.height))
    frame.save(out / f'phase-{phase}.png')
    print(out / f'phase-{phase}.png')
