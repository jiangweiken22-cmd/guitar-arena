#!/usr/bin/env python3
"""Derive seven Home thumbnails from existing art; never rewrite source images.
Run with --check to verify source SHA, deterministic bytes and alpha boundaries.
Use --skills for the existing skills artwork; the default Home set is unchanged.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
from PIL import Image, features

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / 'public/assets/generated'
MANIFEST = ROOT / 'docs/home-image-derivatives-20261018.json'
ICONS = [
    'prototype-icon-entry-rewards-20261001',
    'prototype-icon-entry-skilltree-20261001',
    'prototype-icon-entry-video-20261001',
    'prototype-icon-entry-story-20261001',
    'prototype-icon-entry-poster-20261003',
    'prototype-icon-score-music-20261002',
]
SPECS = [(f'{name}-transparent.png', f'{name}-transparent-192.webp', 192, True) for name in ICONS]
# Wide phone: <=735 CSSpx; Pad <=550px; desktop <=520px (2200px / 12 * 3).
# 1440 preserves ~2x DPR at the largest phone size without a 3024px/5MB download.
SPECS += [('prototype-chapter-banner-castle-20261001.png', 'prototype-chapter-banner-castle-20261001-1440.webp', 1440, False)]


def sha(data):
    return hashlib.sha256(data).hexdigest()


def derive(spec, max_ratio=1 / 8):
    source, target, max_side, alpha = spec
    original = (ASSETS / source).read_bytes()
    with Image.open(io.BytesIO(original)) as image:
        source_dimensions = list(image.size)
        source_mode = image.mode
        resized = image.convert('RGBA' if alpha else 'RGB')
        resized.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    params = {'lossless': True, 'method': 6, 'exact': True} if alpha else {'quality': 84, 'method': 6}
    encoded = io.BytesIO()
    resized.save(encoded, format='WEBP', **params)
    output = encoded.getvalue()
    with Image.open(io.BytesIO(output)) as decoded:
        decoded.load()
        assert decoded.size == resized.size
        if alpha:
            # Lossless WebP preserves every resized RGBA pixel, including edge alpha.
            assert decoded.mode == 'RGBA'
            assert decoded.tobytes() == resized.tobytes()
            assert decoded.getchannel('A').getextrema() == (0, 255)
    assert len(output) < len(original) * max_ratio, target
    entry = {'source': source, 'sourceSha256': sha(original), 'sourceBytes': len(original),
             'sourceDimensions': source_dimensions, 'sourceMode': source_mode,
             'file': target, 'sha256': sha(output), 'bytes': len(output),
             'dimensions': list(resized.size), 'resize': 'Pillow LANCZOS, contain, no crop',
             'encoder': {'format': 'WEBP', **params}, 'rgbaSha256': sha(resized.tobytes()) if alpha else None}
    return entry, output


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--check', action='store_true')
    parser.add_argument('--skills', action='store_true')
    args = parser.parse_args()
    check = args.check
    specs = SPECS
    manifest_path = MANIFEST
    if args.skills:
        # Existing transparent 3D art only: 52–84 CSSpx icons and <=720px hero art.
        # Contain never crops the original canvas; 192/384/768 cover common DPRs.
        specs = []
        for family, count in [('card', 10), ('node', 44), ('branch', 9), ('ill', 62)]:
            sources = sorted(ASSETS.glob(f'prototype-skill-{family}-*-20261001-transparent.png'))
            assert len(sources) == count, f'{family}: approved source inventory changed'
            for source in sources:
                for size in ([384, 768] if family == 'ill' else [192]):
                    specs.append((source.name, f'{source.stem}-{size}.webp', size, True))
        for kind in ['tree', 'teacher']:
            name = f'skills-{kind}-card-20260930'
            specs.append((f'{name}.png', f'{name}-448.webp', 448, True))
        manifest_path = ROOT / 'docs/skills-image-derivatives-20261018.json'
    entries = []
    for spec in specs:
        entry, output = derive(spec, max_ratio=.6 if args.skills else 1 / 8)
        path = ASSETS / entry['file']
        if check:
            assert path.read_bytes() == output, f'{path.name}: bytes drift'
        else:
            path.write_bytes(output)
        entries.append(entry)
    manifest = {'version': 1, 'tool': 'scripts/derive-home-images.py', 'pillow': Image.__version__,
                'webp': features.version('webp'), 'scope': 'Existing approved art only; no new composition or character changes.', 'entries': entries}
    if check:
        assert json.loads(manifest_path.read_text()) == manifest, 'manifest drift'
    else:
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    unique_sources = {entry['source']: entry['sourceBytes'] for entry in entries}
    print(f"{'Verified' if check else 'Derived'} {len(entries)} variants from {len(unique_sources)} originals: {sum(unique_sources.values()):,} source bytes; {sum(e['bytes'] for e in entries):,} variant bytes; originals preserved")


if __name__ == '__main__':
    main()
