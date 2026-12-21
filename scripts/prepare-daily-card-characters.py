#!/usr/bin/env python3
"""Offline, lossless export of the existing reviewed artwork. No supplier calls."""
import hashlib
import json
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'public/assets/generated'
TARGET = ROOT / 'server/assets/daily-card-characters'
DEFAULTS = ['pangda', 'momo', 'lili', 'aju', 'ameng', 'qiqi']
LEGACY = ['yiyi-queen', 'rainbow-kitty', 'phantom-kitty', 'little-cloud', 'messy-cloud']


def digest(data):
    return hashlib.sha256(data).hexdigest()


def main():
    TARGET.mkdir(parents=True, exist_ok=True)
    entries = []
    # Existing reaction cutouts have holes in character faces: do not approve or export.
    inventory = [(char, 'base', f'avatar-default-{char}-20260918-transparent.png', 'shared') for char in DEFAULTS]
    inventory += [(char, 'base', f'avatar-{char}-20260907.webp', 'ken') for char in LEGACY]
    for char, pose, source_name, access in inventory:
        source_path = ROOT / 'reference/daily-card/pangda-base-no-text-v1.png' if char == 'pangda' else SOURCE / source_name
        source_bytes = source_path.read_bytes()
        with Image.open(source_path) as original:
            image = original.convert('RGBA')
        alpha = image.getchannel('A')
        if alpha.getextrema()[0] != 0 or not alpha.getbbox():
            raise ValueError(f'{source_name}: reviewed transparent artwork required')
        name = f'{char}-{pose}-v1.png'
        target = TARGET / name
        image.save(target, format='PNG', compress_level=9)
        with Image.open(target) as exported:
            if exported.convert('RGBA').tobytes() != image.tobytes():
                raise ValueError(f'{source_name}: export changed source RGBA pixels')
        entries.append({
            'templateId': char, 'characterVersion': 'v1', 'pose': pose, 'file': name,
            'access': access, 'reviewStatus': 'approved-existing-builtin',
            'source': str(source_path.relative_to(ROOT)),
            **({'approval': 'text-free-identity-edit-reviewed-20261016'} if char == 'pangda' else {}),
            'sourceSha256': digest(source_bytes), 'sha256': digest(target.read_bytes()),
            'rgbaSha256': digest(image.tobytes()), 'width': image.width, 'height': image.height,
            'bounds': list(alpha.getbbox()), 'alphaRange': list(alpha.getextrema()),
        })
    manifest = {'version': 1, 'preparation': 'lossless-rgba-export-v1',
                'releaseScope': 'server-only; never copy to dist or public', 'entries': entries}
    (TARGET / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    print(f'Exported and verified {len(entries)} existing character images; no generation performed.')


if __name__ == '__main__':
    main()
