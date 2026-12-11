"""离线压缩三类随包截图并同步引用。默认只校验，--apply 才写入。需要 Python 3.11+ 和 Pillow（含 WebP）。"""
import argparse
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tempfile

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
POLICY = {
    'task-shots': (1440, 80),
    'storyline-images': (1600, 80),
    'season-images': (1600, 78),
}
REFERENCES = {
    'task-guides.json': 'task-shots',
    'storylines.json': 'storyline-images',
    'storylines-branches.json': 'storyline-images',
    'season-documents.json': 'season-images',
}
TASK_REF = re.compile(r'data-shot="([\w-]+)"')


def digest(path):
    with path.open('rb') as file:
        return hashlib.file_digest(file, 'sha256').digest()


def encode(job):
    source, target, limit, quality = job
    with Image.open(source) as image:
        if image.format != 'WEBP' or getattr(image, 'is_animated', False):
            raise ValueError(f'{source}: expected a single-frame WebP')
        image.load()
        original_size = image.size
        if target and max(original_size) > limit:
            image.thumbnail((limit, limit), Image.Resampling.LANCZOS)
            encoded = io.BytesIO()
            image.save(encoded, 'WEBP', quality=quality, method=4, exact=True)
            if encoded.tell() < source.stat().st_size:
                target.write_bytes(encoded.getbuffer())
                return target, image.size, True
        return source, original_size, False


def prepare(directory, staging, policy, apply, pool):
    files = sorted(directory.glob('*.webp'))
    empty, by_hash = set(), defaultdict(list)
    for file in files:
        if file.stat().st_size == 0:
            empty.add(file.name)
        else:
            by_hash[digest(file)].append(file)
    jobs = [(group[0], staging / group[0].name if apply else None, *policy) for group in by_hash.values()]
    kept, aliases, resized = {}, {}, 0
    output_hashes = {}
    for group, (output, size, encoded) in zip(by_hash.values(), pool.map(encode, jobs)):
        canonical = output_hashes.setdefault(digest(output), group[0].name)
        if canonical == group[0].name:
            kept[canonical] = (output, size)
            resized += encoded
        for file in group:
            if file.name != canonical:
                aliases[file.name] = canonical
    stats = dict(before=len(files), beforeBytes=sum(f.stat().st_size for f in files),
                 after=len(kept), afterBytes=sum(f.stat().st_size for f, _ in kept.values()),
                 deduplicated=len(aliases), empty=len(empty), resized=resized,
                 keptOversize=sum(max(size) > policy[0] for _, size in kept.values()))
    return kept, aliases, empty, stats


def rewrite_references(value, kind, kept, aliases, empty):
    image_ref = re.compile(rf'{kind}/([\w-]+\.webp)')
    empty_img = re.compile(r'<img\b[^>]*\bsrc="' + image_ref.pattern + r'"[^>]*>')
    count = 0

    def resolve(name):
        nonlocal count
        count += 1
        dest = aliases.get(name, name)
        if dest not in kept:
            raise ValueError(f'{kind}/{name}: missing image')
        return dest

    def walk(node):
        if isinstance(node, dict):
            return {k: walk(v) for k, v in node.items()}
        if isinstance(node, list):
            return [walk(v) for v in node if not (isinstance(v, str) and v.startswith(f'{kind}/')
                    and v.split('/', 1)[1] in empty)]
        if not isinstance(node, str):
            return node
        if kind == 'task-shots':
            return TASK_REF.sub(lambda m: f'data-shot="{Path(resolve(m[1] + ".webp")).stem}"', node)
        node = empty_img.sub(lambda m: '' if m[1] in empty else m[0], node)
        return image_ref.sub(lambda m: f'{kind}/{resolve(m[1])}', node)

    return walk(value), count


def atomic_write(path, payload):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + '.', delete=False) as target:
        tmp = Path(target.name)
        try:
            target.write(payload)
            target.close()
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def run(apply, workers):
    data = ROOT / 'data'
    # 中止时只丢中间文件。扫描、解码及引用校验通过后才开始修改正式目录。
    with tempfile.TemporaryDirectory(prefix='static-images-', dir=ROOT / 'build') as scratch, \
            ProcessPoolExecutor(max_workers=workers) as pool:
        groups = {}
        for kind, policy in POLICY.items():
            stage = Path(scratch) / kind
            stage.mkdir()
            groups[kind] = prepare(data / kind, stage, policy, apply, pool)
        pending = {}
        for filename, kind in REFERENCES.items():
            path = data / filename
            old = path.read_bytes()
            kept, aliases, empty, stats = groups[kind]
            if not apply and (aliases or empty):
                raise ValueError(f'{kind}: {len(aliases)} duplicate files, {len(empty)} empty files')
            original = json.loads(old)
            updated, count = rewrite_references(original, kind, kept, aliases, empty)
            stats.setdefault('references', {})[filename] = count
            if kind == 'season-images':
                points = [point for entry in updated['maps'].values() for point in entry['points']
                          if point.get('imageLocal')]
                point_bytes = sum(kept[Path(point['imageLocal']).name][0].stat().st_size for point in points)
                updated['images'] = {**updated['images'], 'count': len(points), 'bytes': point_bytes,
                                     'note': '离线位置参考截图（源自站台公开 CDN，WebP）。点击地图上的赛季文件标记即可查看。'}
            if original != updated:
                if not apply:
                    raise ValueError(f'{filename}: reference metadata differs from the actual files')
                indent = 2 if b'\n' in old.rstrip() else None
                text = json.dumps(updated, ensure_ascii=False, indent=indent,
                                  separators=None if indent else (',', ':'))
                pending[path] = (text + ('\n' if old.endswith(b'\n') else '')).encode()

        manifest_path = data / 'task-shots/manifest.json'
        manifest = json.loads(manifest_path.read_bytes())
        kept, _, _, stats = groups['task-shots']
        files = {Path(name).stem: {'file': name, 'bytes': f.stat().st_size}
                 for name, (f, _) in kept.items()}
        sizes = {key: {'w': kept[rec['file']][1][0], 'h': kept[rec['file']][1][1], 'bytes': rec['bytes']}
                 for key, rec in files.items()}
        max_edge, quality = POLICY['task-shots']
        updated = {**manifest, 'count': stats['after'], 'bytes': stats['afterBytes'],
                   'files': files, 'sizes': sizes,
                   'optimization': {'maxEdge': max_edge, 'webpQuality': quality}}
        if manifest != updated:
            if not apply:
                raise ValueError('task-shots/manifest.json: metadata differs from the actual files')
            pending[manifest_path] = json.dumps(updated, ensure_ascii=False, indent=1).encode()

        if apply:
            for kind, (kept, _, _, _) in groups.items():
                for name, (source, _) in kept.items():
                    dest = data / kind / name
                    if source != dest:
                        atomic_write(dest, source.read_bytes())
            for path, payload in pending.items():
                atomic_write(path, payload)
            for kind, (_, aliases, empty, _) in groups.items():
                for name in sorted(aliases.keys() | empty):
                    (data / kind / name).unlink()
        print(json.dumps({kind: stats for kind, (*_, stats) in groups.items()}, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--workers', type=int, default=min(8, os.cpu_count() or 1))
    options = parser.parse_args()
    run(options.apply, options.workers)
