#!/usr/bin/env python3
"""把彩蛋素材压成小程序 160×160 缩略图。

用法: python scripts/make-miniprogram-egg-thumbs.py
来源: public/assets/generated/  →  产物: miniprogram/images/eggs/
- 每个缩略图 ≤30KB(主包 2MB 限制),PNG 保留 alpha。
- 素材缺失时生成通用彩蛋剪影占位(明确非正式素材),并打印 [MISSING] 提示,
  素材组交付后重跑本脚本即可原位补替。
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / 'public' / 'assets' / 'generated'
OUT_DIR = ROOT / 'miniprogram' / 'images' / 'eggs'
SIZE = 160
MAX_BYTES = 30 * 1024

# (源文件名, 缩略图文件名, 中文名, 抠底方式) —— 缩略图名不带日期戳,保证 WXML 引用稳定。
# 两张旧素材为不透明深色底(RGB),小程序端统一按亮度软抠底,使 6 格剪影视觉一致;
# 只处理缩略图,源图与 Web/PWA 端引用不受影响。
EGGS = [
    ('egg-firefly-note.png', 'firefly-note.png', '萤火音符', 'luma'),
    ('egg-stardust-fork.png', 'stardust-fork.png', '星尘调音叉', 'luma'),
    ('egg-pinecone-metronome-20260825.png', 'pinecone-metronome.png', '松果节拍器', None),
    ('egg-moonlight-pick-20260825.png', 'moonlight-pick.png', '月光拨片', None),
    ('egg-rainbow-capo-20260825.png', 'rainbow-capo.png', '彩虹变调夹', None),
    ('egg-brook-slide-20260825.png', 'brook-slide.png', '小溪滑棒', None),
]

# 占位剪影用色:与技能树 locked 态一致的灰绿,透明底
SILHOUETTE = (149, 158, 143, 255)  # #959e8f
SHINE = (245, 242, 232, 90)        # 暖纸色微光


def egg_mask(size: int) -> Image.Image:
    """上窄下宽的蛋形 mask(超采样后缩小,边缘柔和)。"""
    scale = 4
    big = size * scale
    mask = Image.new('L', (big, big), 0)
    draw = ImageDraw.Draw(mask)
    cx, top, bottom = big / 2, big * 0.06, big * 0.94
    rx, ry = big * 0.34, (bottom - top) / 2
    cy = (top + bottom) / 2
    # 蛋形 = 下半圆偏大 + 上半圆偏窄,用两段椭圆拼接
    draw.pieslice([cx - rx * 0.92, cy - ry * 1.06, cx + rx * 0.92, cy + ry * 0.72], 180, 360, fill=255)
    draw.pieslice([cx - rx, cy - ry * 0.55, cx + rx, cy + ry], 0, 180, fill=255)
    draw.rectangle([cx - rx * 0.92, cy - ry * 0.17, cx + rx * 0.92, cy + ry * 0.09], fill=255)
    return mask.resize((size, size), Image.LANCZOS)


def make_placeholder(path: Path) -> None:
    img = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
    mask = egg_mask(SIZE)
    body = Image.new('RGBA', (SIZE, SIZE), SILHOUETTE)
    img.paste(body, (0, 0), mask)
    # 左上角一道柔和高光,保留绘本感
    shine = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(shine).ellipse([SIZE * 0.28, SIZE * 0.14, SIZE * 0.5, SIZE * 0.34], fill=SHINE)
    img.alpha_composite(Image.composite(shine, Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0)), mask))
    img.save(path, 'PNG', optimize=True)


def luma_key(im: Image.Image) -> Image.Image:
    """深色底 RGB 图按亮度软抠底:背景近黑 → 全透明,发光主体 → 不透明。"""
    rgba = im.convert('RGBA')
    lo, hi = 28, 110
    alpha = rgba.convert('L').point(
        lambda v: 0 if v <= lo else 255 if v >= hi else round((v - lo) * 255 / (hi - lo))
    )
    rgba.putalpha(alpha)
    return rgba


def shrink_to_limit(img: Image.Image, path: Path) -> int:
    img.save(path, 'PNG', optimize=True)
    size = path.stat().st_size
    if size <= MAX_BYTES:
        return size
    # 超限时自适应量化(P 模式 + tRNS,半透明 alpha 保留),仍超限则逐级减色
    for colors in (256, 128, 64):
        quantized = img.quantize(colors=colors, method=Image.FASTOCTREE)
        quantized.save(path, 'PNG', optimize=True)
        size = path.stat().st_size
        if size <= MAX_BYTES:
            return size
    return size


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    missing = []
    failures = []
    for src_name, thumb_name, cn_name, key in EGGS:
        src = SRC_DIR / src_name
        out = OUT_DIR / thumb_name
        if not src.exists():
            make_placeholder(out)
            missing.append(src_name)
            print(f'[MISSING] {src_name} → 占位剪影 {thumb_name} ({out.stat().st_size / 1024:.1f}KB)')
            continue
        with Image.open(src) as im:
            im = luma_key(im) if key == 'luma' else im.convert('RGBA')
            im.thumbnail((SIZE, SIZE), Image.LANCZOS)
            canvas = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
            canvas.paste(im, ((SIZE - im.width) // 2, (SIZE - im.height) // 2), im)
        size = shrink_to_limit(canvas, out)
        # 重新打开验证完整性:尺寸、模式、alpha(RGBA 的 A 通道或 P 的 tRNS)
        with Image.open(out) as check:
            check.load()
            has_alpha = 'A' in check.getbands() or (check.mode == 'P' and 'transparency' in check.info)
            assert check.size == (SIZE, SIZE) and check.mode in ('RGBA', 'P') and has_alpha, f'{thumb_name} 校验失败'
        status = 'OK' if size <= MAX_BYTES else 'OVERSIZE'
        if size > MAX_BYTES:
            failures.append(thumb_name)
        print(f'[{status}] {src_name} → {thumb_name} ({size / 1024:.1f}KB)')

    if missing:
        print(f'\n{len(missing)} 张素材暂未交付,已用占位剪影;交付后重跑本脚本即可补替。')
    if failures:
        print(f'\n{len(failures)} 张缩略图超过 30KB: {failures}', file=sys.stderr)
        return 1
    print('\n全部缩略图 ≤30KB,校验通过。')
    return 0


if __name__ == '__main__':
    sys.exit(main())
