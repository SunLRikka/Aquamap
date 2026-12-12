"""Refresh compact unlock metadata from the Chinese Wiki task cards."""
from concurrent.futures import ThreadPoolExecutor
from html import unescape
import json
from pathlib import Path
import re
from urllib.request import Request, urlopen
import argparse

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data'
SOURCE = 'https://www.eftarkov.com/task/'
IDENTIFIER = re.compile(r'^[a-f0-9]{24}$')


def read(name):
    return json.loads((DATA / name).read_text(encoding='utf8'))


def text(fragment):
    return ' '.join(unescape(re.sub(r'<[^>]*>', ' ', fragment)).split())


def parse_page(page, trader_ids):
    head = page.split('task-title-en mb-3', 1)[0]
    owner = re.search(r'/uploads/trader/([a-f0-9]{24})\.webp', head)
    tier = re.search(r'>\s*好感\s+LL\s*([1-4])\s*</span>', head)
    level = re.search(r'>\s*等级\s+([0-9]+)\+\s*</span>', head)
    result = {}
    prerequisite_card = re.search(r'前置任务</div>(.*?)</div>\s*</div>', page, re.S)
    if prerequisite_card:
        prerequisites = []
        for task_id, detail in re.findall(r'<a href="/task/([a-f0-9]{24})"[^>]*>(.*?)</a>', prerequisite_card[1], re.S):
            status = re.search(r'\((完成任务|接受任务)\)', detail)
            if status:
                prerequisites.append({'id': task_id, 'accepted': status[1] == '接受任务'})
        if prerequisites:
            result['prerequisites'] = prerequisites
    if owner and tier:
        result['tier'] = int(tier[1])
    if level and int(level[1]) > 1:
        result['level'] = int(level[1])
    for fragment in re.findall(r'<div class="task-hint[^"]*"[^>]*>(.*?)</div>', page, re.S):
        hint = text(fragment)
        alternatives = [
            {'tier': int(ll), 'count': int(count), **({'faction': faction} if faction else {})}
            for faction, count, ll in re.findall(r'(?:(BEAR|USEC)\s*[：:]\s*)?完成\s*任意\s*(\d+)\s*个\s*LL\s*([1-4])\s*任务', hint)
        ]
        if owner and alternatives:
            result['any'] = {'traderId': owner[1], 'options': alternatives}
        for matcher, bound in (
            (r'(Fence|黑商)(?:声望|好感)(?:为)?\s*(-?\d+(?:\.\d+)?)\s*或更低', 'max'),
            (r'(Fence|黑商)(?:声望|好感)(?:为)?\s*(-?\d+(?:\.\d+)?)', 'min'),
        ):
            standing = re.search(matcher, hint)
            if standing:
                result['standing'] = {'traderId': trader_ids['Fence'], bound: float(standing[2])}
                break
        if '全商人皇冠' in hint:
            result['crown'] = True
        # Named groups in these hints gate on trust level. The card badge is the task tier.
        group = re.search(r'([A-Za-z]+(?:、[A-Za-z]+)+)[， ]*(?:这些)?商人好感\s*(?:LL\s*)?([1-4])', hint)
        if group:
            ids = [trader_ids[name] for name in group[1].split('、')]
            result['traderLevels'] = [{'traderId': tid, 'level': int(group[2])} for tid in ids]
        elif owner and '必须达到商人好感' in hint and tier:
            result['traderLevels'] = [{'traderId': owner[1], 'level': int(tier[1])}]
        if not (alternatives or standing or '全商人皇冠' in hint or group or '必须达到商人好感' in hint):
            # Keep authoritative special unlocks that need state AquaMap cannot observe.
            if re.search('专属任务线|才能解锁|后解锁此任务|后解锁本任务|自动获得本任务|才能找|转生任务|即解锁', hint):
                result.setdefault('notes', []).append(hint)
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--cache', type=Path, help='Directory of previously downloaded task HTML pages')
    args = parser.parse_args()
    dump = read('quests-dump.json')
    guides = read('task-guides.json')['guides']
    overlay = read('quests-overlay.json')
    trader_ids = {entry['nickname']: entry['id'] for entry in dump['traders']}
    task_ids = {
        *(task['id'] for task in dump['tasks']),
        *(task['id'] for task in overlay['tasks']),
        *guides,
    }

    def fetch(task_id):
        if args.cache:
            return (args.cache / (task_id + '.html')).read_text(encoding='utf8')
        request = Request(SOURCE + task_id, headers={'User-Agent': 'AquaMap offline data refresh'})
        with urlopen(request, timeout=25) as response:
            return response.read().decode('utf8')

    def parse(task_id):
        return task_id, parse_page(fetch(task_id), trader_ids)

    ids = sorted(task_id for task_id in task_ids if IDENTIFIER.fullmatch(task_id))
    with ThreadPoolExecutor(max_workers=4) as pool:
        requirements = {task_id: info for task_id, info in pool.map(parse, ids) if info}
    economy = {item['id']: item['name'] for item in read('economy-dump.json')['items']}
    quest_names = dump['items']
    aliases = {
        item_id: (economy.get(item_id) or quest_names[item_id]).removesuffix(' 默认')
        for guide in guides.values()
        for item_id in re.findall(r'<a data-item="([a-f0-9]{24})"[^>]*>\1</a>', guide.get('rewardsHtml') or '')
    }
    result = {'source': SOURCE + '<id>', 'checked': len(ids), 'requirements': requirements, 'rewardNames': dict(sorted(aliases.items()))}
    rows = ['{', '  "source": ' + json.dumps(result['source']) + ',', f'  "checked": {len(ids)},', '  "requirements": {']
    rows += [f'    "{task_id}": {json.dumps(info, ensure_ascii=False)}{"," if i < len(requirements) - 1 else ""}'
             for i, (task_id, info) in enumerate(requirements.items())]
    rows += ['  },', '  "rewardNames": ' + json.dumps(result['rewardNames'], ensure_ascii=False), '}']
    (DATA / 'quest-wiki-requirements.json').write_text('\n'.join(rows) + '\n', encoding='utf8')
    print(f'Checked {len(ids)} Wiki pages, {len(requirements)} have unlock metadata, resolved {len(aliases)} reward IDs')


if __name__ == '__main__':
    main()
