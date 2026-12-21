#!/usr/bin/env python3
"""确定性皮肤 GIF 组装(2026-10-03 §一.4):

输入:4-6 张 PNG/JPEG/WebP 帧(不透明输入先抠纯色背景,同尺寸且脚底锚点一致)
输出:透明 GIF,6-8fps,循环,尺寸与帧一致;不带任何文字/UI。

用法:
  python3 scripts/assemble-skin-gif.py <out.gif> <frame1.png> <frame2.png> [...]

确定性约定(同一输入永远产出同一字节):
- 帧顺序 = 参数顺序;duration 固定 143ms(≈7fps);
- 透明索引统一 0,disposal=2(每帧清场),不启用优化/抖动差异;
- 不做缩放/裁剪:帧尺寸与脚底锚点由组装前的检查把关。
"""
import subprocess
import sys
import tempfile
from pathlib import Path
from PIL import Image

DURATION_MS = 143  # ≈7fps(规格 6–8fps)

def main() -> int:
    if len(sys.argv) < 4:
        print('usage: assemble-skin-gif.py <out.gif> <frame1.png> <frame2.png> [...]', file=sys.stderr)
        return 2
    out_path, frame_paths = sys.argv[1], sys.argv[2:]
    if not (4 <= len(frame_paths) <= 6):
        print(f'需要 4-6 帧,收到 {len(frame_paths)} 帧', file=sys.stderr)
        return 2
    frames = []
    anchors = []
    temp_dir = tempfile.TemporaryDirectory(prefix='skin-cutout-')
    for index, path in enumerate(frame_paths):
        source = Image.open(path)
        if source.format not in ('PNG', 'JPEG', 'WEBP'):
            print(f'皮肤帧格式不支持:{path}', file=sys.stderr)
            return 2
        width, height = source.size
        corners = ((0, 0), (width - 1, 0), (0, height - 1), (width - 1, height - 1))
        if source.format != 'PNG' or 'A' not in source.getbands() or all(source.getchannel('A').getpixel(point) > 8 for point in corners):
            cut_input = Path(temp_dir.name) / f'{index}-input.png'
            cut_output = Path(temp_dir.name) / f'{index}-cut.png'
            source.convert('RGBA').save(cut_input)
            cut = subprocess.run([sys.executable, str(Path(__file__).with_name('cutout_uniform_bg.py')), str(cut_input), str(cut_output)], capture_output=True, text=True)
            if cut.returncode != 0:
                print(f'皮肤帧抠底失败:{path}', file=sys.stderr)
                return 2
            source = Image.open(cut_output)
        frame = source.convert('RGBA')
        alpha = frame.getchannel('A')
        width, height = frame.size
        if any(alpha.getpixel(point) > 8 for point in ((0, 0), (width - 1, 0), (0, height - 1), (width - 1, height - 1))):
            print(f'皮肤帧四角必须透明:{path}', file=sys.stderr)
            return 2
        visible = alpha.point(lambda value: 255 if value >= 128 else 0)
        bbox = visible.getbbox()
        if not bbox or bbox[2] - bbox[0] < width // 4 or bbox[3] - bbox[1] < height // 3:
            print(f'皮肤帧缺少完整角色主体:{path}', file=sys.stderr)
            return 2
        if sum(1 for value in alpha.getdata() if value < 8) < width * height // 12:
            print(f'皮肤帧透明区域不足:{path}', file=sys.stderr)
            return 2
        anchors.append(((bbox[0] + bbox[2]) / 2, bbox[3]))
        frames.append(frame)
    width, height = frames[0].size
    for path, frame in zip(frame_paths, frames):
        if frame.size != (width, height):
            print(f'帧尺寸不一致:{path} 是 {frame.size},应为 {(width, height)}', file=sys.stderr)
            return 2
    if max(x for x, _ in anchors) - min(x for x, _ in anchors) > width * 0.12 or max(y for _, y in anchors) - min(y for _, y in anchors) > height * 0.04:
        print('皮肤帧主体中心或脚底锚点漂移过大', file=sys.stderr)
        return 2

    # Reserve palette index 0 for transparency; Pillow's direct RGBA→GIF
    # conversion does not guarantee that index 0 is the transparent color.
    indexed = []
    for frame in frames:
        rgb = frame.convert('RGB').quantize(colors=255)
        alpha = frame.getchannel('A')
        pixels = bytes(0 if opacity < 128 else index + 1 for index, opacity in zip(rgb.tobytes(), alpha.tobytes()))
        palette = Image.new('P', frame.size)
        palette.frombytes(pixels)
        palette.putpalette([0, 0, 0] + rgb.getpalette()[:255 * 3])
        indexed.append(palette)
    indexed[0].save(
        out_path,
        save_all=True,
        append_images=indexed[1:],
        duration=DURATION_MS,
        loop=0,
        disposal=2,
        transparency=0,
        optimize=False,
    )
    print(f'GIF assembled: {out_path} ({len(frames)} frames @ {DURATION_MS}ms)')
    return 0

if __name__ == '__main__':
    sys.exit(main())
