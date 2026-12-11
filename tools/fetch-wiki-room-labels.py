"""Extract visible room numbers from the Wiki floor SVGs.

Usage: python tools/fetch-wiki-room-labels.py CACHE_DIR > rooms.json
The cache must contain <mapId>-<floor>.svg. Missing files are downloaded
from the corresponding Wiki asset URL. Output uses the coordinates of the
Wiki map-config markers, i.e. root SVG viewBox origin subtracted.
"""
import json
import math
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

MAPS = ('56f40101d2720b2a4d8b45d6', '5704e554d2720bac5b8b456e')
NUMBER = r'[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?'


def transform_point(point, transform):
    for operation, args in reversed(re.findall(r'(\w+)\(([^)]*)\)', transform or '')):
        values = list(map(float, re.findall(NUMBER, args)))
        x, y = point
        if operation == 'translate':
            point = (x + values[0], y + (values[1] if len(values) > 1 else 0))
        elif operation == 'matrix':
            a, b, c, d, e, f = values
            point = (a*x + c*y + e, b*x + d*y + f)
        elif operation == 'rotate':
            angle = math.radians(values[0])
            cx, cy = values[1:] if len(values) == 3 else (0, 0)
            point = (cx + math.cos(angle)*(x-cx) - math.sin(angle)*(y-cy),
                     cy + math.sin(angle)*(x-cx) + math.cos(angle)*(y-cy))
        else:
            raise ValueError(f'Unsupported transform: {operation}')
    return point


def visible(element):
    style = re.sub(r'\s+', '', element.get('style', ''))
    return (element.get('display') != 'none' and 'display:none' not in style
            and 'opacity:0.05' not in style and element.get('opacity') != '0.05')


def extract(data, map_id, floor):
    root = ET.fromstring(data)
    vx, vy, _, _ = map(float, root.get('viewBox').split())
    parents = {child: parent for parent in root.iter() for child in parent}
    labels = []
    for element in root.iter():
        if element.tag.rsplit('}', 1)[-1] != 'text':
            continue
        name = ''.join(''.join(element.itertext()).split())
        if not re.fullmatch(str(floor) + r'\d{2}', name):
            continue
        chain = [element]
        while chain[-1] in parents:
            chain.append(parents[chain[-1]])
        if not all(map(visible, chain)):
            continue
        # Only inspect the explicitly named dorm groups on Customs.
        if map_id == MAPS[0] and not any(re.fullmatch(r'dorms[23]-lvl' + str(floor), x.get('id', '')) for x in chain):
            continue
        # Use the source text's baseline with its approximate glyph-centre offset.
        # The latter improves centering inside the room without inventing positions.
        font = re.search(r'font(?:-size)?:[^;]*?(' + NUMBER + r')px', element.get('style', ''))
        size = float(font[1]) if font else 0
        point = (float(element.get('x', 0)) + size * .8, float(element.get('y', 0)) - size * .35)
        for node in chain:
            point = transform_point(point, node.get('transform'))
        x, y = (round(point[0] - vx, 3), round(point[1] - vy, 3))
        # Pixel coordinates and floor distinguish identical room numbers in two wings.
        labels.append({'id': f'room:{map_id}:{floor}:{name}:{x}:{y}', 'name': name,
                       'floor': str(floor), 'x': x, 'y': y})
    return labels


def main():
    cache = Path(sys.argv[1])
    cache.mkdir(parents=True, exist_ok=True)
    result = {}
    for map_id in MAPS:
        result[map_id] = []
        for floor in (1, 2, 3):
            file = cache / f'{map_id}-{floor}.svg'
            if not file.exists():
                url = f'https://www.eftarkov.com/assets/maps/{map_id}/{floor}.svg'
                with urllib.request.urlopen(url, timeout=30) as response:
                    file.write_bytes(response.read())
            labels = extract(file.read_bytes(), map_id, floor)
            if not labels:
                raise ValueError(f'No visible room numbers: {file}')
            result[map_id].extend(labels)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
