#!/usr/bin/env python3
"""Size/format-only derivatives of existing practice art; originals stay intact."""
import argparse
import hashlib
import io
import json
from pathlib import Path

from PIL import Image, features

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / 'public/assets/generated'
MANIFEST = ROOT / 'docs/practice-image-derivatives-20261018.json'
SCENES = ('forest-discovery', 'map-clue', 'dig-treasure', 'friendly-monster',
          'cute-sprite', 'star-note', 'rainbow-bridge', 'campfire-rest',
          'music-gate', 'meet-companion', 'star-rain', 'finish-chest')
SOURCES = [f'practice-adventure-scene-{name}-20261003.png' for name in SCENES]
SOURCES += ['metronome-practice-empty-20260922-v1.png']


def sha(data):
    return hashlib.sha256(data).hexdigest()


def derive(source):
    original = (ASSETS / source).read_bytes()
    with Image.open(io.BytesIO(original)) as image:
        dimensions = list(image.size)
        assert image.mode == 'RGB', source
        resized = image.copy()
        resized.thumbnail((768, 768), Image.Resampling.LANCZOS)
    encoded = io.BytesIO()
    params = {'quality': 84, 'method': 6}
    resized.save(encoded, 'WEBP', **params)
    output = encoded.getvalue()
    with Image.open(io.BytesIO(output)) as image:
        image.load()
        assert image.mode == 'RGB' and image.size == resized.size
    assert len(output) < len(original) / 8, source
    file = source.removesuffix('.png') + '-768.webp'
    return {'source': source, 'sourceSha256': sha(original), 'sourceBytes': len(original),
            'sourceDimensions': dimensions, 'file': file, 'sha256': sha(output),
            'bytes': len(output), 'dimensions': list(resized.size),
            'resize': 'Pillow LANCZOS, contain, no crop',
            'encoder': {'format': 'WEBP', **params}}, output


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--check', action='store_true')
    check = parser.parse_args().check
    entries = []
    for source in SOURCES:
        entry, output = derive(source)
        path = ASSETS / entry['file']
        if check:
            assert path.read_bytes() == output, path.name + ': bytes drift'
        else:
            path.write_bytes(output)
        entries.append(entry)
    manifest = {'version': 1, 'tool': 'scripts/derive-practice-images.py',
                'pillow': Image.__version__, 'webp': features.version('webp'),
                'scope': 'Existing decorative practice scenes and empty state only; not daily knowledge cards.',
                'entries': entries}
    if check:
        assert json.loads(MANIFEST.read_text()) == manifest, 'manifest drift'
    else:
        MANIFEST.write_text(json.dumps(manifest, indent=2) + '\n')
    print(f"{'Verified' if check else 'Derived'} {len(entries)} images: "
          f"{sum(e['sourceBytes'] for e in entries):,} → {sum(e['bytes'] for e in entries):,} bytes")


if __name__ == '__main__':
    main()
