from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from html import unescape
from io import BytesIO
import json
from pathlib import Path
import re
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data'
BASE = 'https://www.eftarkov.com'
UA = 'AquaMap/2.5 (+https://github.com/Watermiao1/Aquamap; open-source offline companion)'
ID = re.compile(r'[0-9a-f]{24}')
SHOT = re.compile(r'[A-Za-z0-9_-]+')
ASSET = re.compile(r'/uploads/(?:base|512|task|infoImg)/[A-Za-z0-9_.-]+')


def read_json(filename):
    return json.loads((DATA / filename).read_text(encoding='utf-8'))


def request(route):
    for attempt in range(2):
        try:
            with urlopen(Request(BASE + route, headers={'User-Agent': UA}), timeout=20) as response:
                if not response.url.startswith(BASE + '/'):
                    raise ValueError('unexpected redirect')
                return response.read(12 * 1024 * 1024)
        except HTTPError as error:
            if error.code < 500 or attempt:
                raise
        except (URLError, TimeoutError):
            if attempt:
                raise


def text(fragment):
    return ' '.join(unescape(re.sub(r'<[^>]+>', '', fragment)).split())


def webp(route, destination, size, quality, write):
    if not ASSET.fullmatch(route):
        raise ValueError('unexpected image path')
    with Image.open(BytesIO(request(route))) as image:
        image.load()
        image.thumbnail(size, Image.Resampling.LANCZOS)
        output = BytesIO()
        image.save(output, 'WEBP', quality=quality, method=6)
    if write:
        destination.write_bytes(output.getvalue())


def item_record(item_id, write):
    route = '/item/' + item_id
    html = request(route).decode('utf-8')
    title = re.search(r'<h1\b[^>]*>(.*?)</h1>', html, re.S | re.I)
    name = text(title[1]) if title else ''
    if not name or name in {'404', '物品未找到', '未找到物品', '物品不存在', '逃离塔科夫中文Wiki'}:
        raise ValueError('item heading missing')
    record = {'name': name, 'wikiUrl': BASE + route}
    description = re.search(r'<p\b[^>]*\bitem-hero-description\b[^>]*>(.*?)</p>', html, re.S | re.I)
    if not description:
        description = re.search(r'<meta\s+name="description"\s+content="([^"]*)"', html, re.I)
    if description and text(description[1]):
        record['description'] = text(description[1])
    icon = DATA / 'item-icons' / f'{item_id}.webp'
    base = f'/uploads/base/{item_id}-base-image.webp'
    cover = f'/uploads/512/{item_id}-512.webp'
    statuses = []
    if icon.is_file():
        record['icon'] = icon.name
    else:
        for source in (base, cover):
            if source not in html:
                continue
            try:
                webp(source, icon, (128, 128), 82, write)
                record['icon'] = icon.name
                break
            except (ValueError, OSError):
                continue
        if 'icon' not in record:
            statuses.append('missing-icon')
    if 'description' not in record:
        statuses.append('missing-description')
    return record, statuses


def task_items():
    dump = read_json('quests-dump.json')
    overlay = read_json('quests-overlay.json')
    tasks = {task['id']: task for task in overlay.get('tasks', []) if ID.fullmatch(task['id'])}
    tasks.update({task['id']: task for task in dump['tasks']})
    for task in tasks.values():
        patches = overlay.get('patches', {}).get(task['id'], {}).get('objectives', {})
        for objective in task.get('objectives', []):
            objective = {**objective, **patches.get(objective['id'], {})}
            for item_id in [objective.get('item'), *objective.get('itemIds', []), *objective.get('requiredKeys', [])]:
                if isinstance(item_id, str) and ID.fullmatch(item_id) and not dump['items'].get(item_id):
                    yield item_id


def absent_shots():
    for guide in read_json('task-guides.json')['guides'].values():
        for shot in guide['shots']:
            if SHOT.fullmatch(shot) and not (DATA / 'task-shots' / f'{shot}.webp').is_file():
                yield shot


def download_shot(shot, write):
    dst = DATA / 'task-shots' / f'{shot}.webp'
    for extension in ('webp', 'png', 'jpg', 'jpeg'):
        try:
            webp(f'/uploads/infoImg/{shot}.{extension}', dst, (1600, 1600), 82, write)
            return True
        except (ValueError, OSError):
            continue
    return False


def main():
    parser = argparse.ArgumentParser(description='Recover Chinese Wiki task items and absent local WebP guide screenshots.')
    parser.add_argument('--write', action='store_true')
    parser.add_argument('--only', choices=['items', 'shots'])
    args = parser.parse_args()
    output = DATA / 'task-items.json'
    preserved = read_json(output.name)['items'] if output.exists() else {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        if args.only != 'shots':
            item_ids = sorted(set(task_items()))

            def get(item_id):
                try:
                    return item_record(item_id, args.write)
                except (OSError, ValueError) as error:
                    return None, [f'unavailable: {error}']

            counts = Counter()
            failures = {}
            items = dict(preserved)
            for item_id, (record, issues) in zip(item_ids, pool.map(get, item_ids)):
                if record:
                    existing = items.get(item_id, {})
                    items[item_id] = {**existing, **record}
                    counts['resolved'] += 1
                if issues:
                    failures[item_id] = issues
                    counts.update(issues)
            print(json.dumps({'itemCandidates': len(item_ids), 'items': dict(counts), 'gaps': failures}, ensure_ascii=False))
            if args.write:
                payload = {'source': BASE + '/item/<id>', 'items': dict(sorted(items.items()))}
                output.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        if args.only != 'items':
            shots = sorted(set(absent_shots()))
            failed = [shot for shot, ok in zip(shots, pool.map(lambda shot: download_shot(shot, args.write), shots)) if not ok]
            print(json.dumps({'shotCandidates': len(shots), 'resolved': len(shots) - len(failed), 'unavailable': failed}))


if __name__ == '__main__':
    main()
