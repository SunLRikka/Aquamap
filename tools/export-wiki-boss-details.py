"""Export structured Boss facts from eftarkov.com. Use --fetch to refresh the HTML cache."""
import argparse
import json
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path

SITE = "https://www.eftarkov.com"
ROOT = Path(__file__).resolve().parent.parent
ENTITY_PATH = re.compile(r"/(?:boss|item|task|map)/[a-f0-9]{24}(?:\?marker=[a-f0-9]{24})?")
MEDIA_PATH = re.compile(r"/uploads/(?:[a-zA-Z0-9_/.-]|%20)+\.(?:aac|mp3|ogg|webp|png|jpg|jpeg)")


@dataclass
class Element:
    tag: str
    attrs: dict = field(default_factory=dict)
    children: list = field(default_factory=list)

    def select(self, *, tag=None, cls=None):
        for child in self.children:
            if isinstance(child, Element):
                if (tag is None or child.tag == tag) and (cls is None or cls in child.attrs.get("class", "").split()):
                    yield child
                yield from child.select(tag=tag, cls=cls)

    def first(self, **selector):
        return next(self.select(**selector), Element(""))

    def text(self):
        pieces = (child.text() if isinstance(child, Element) else child for child in self.children)
        return " ".join(" ".join(pieces).split())


class Page(HTMLParser):
    VOID = set("area base br col embed hr img input link meta param source track wbr".split())

    def __init__(self, html):
        super().__init__(convert_charrefs=True)
        self.root = Element("document")
        self.stack = [self.root]
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        node = Element(tag, dict(attrs))
        self.stack[-1].children.append(node)
        if tag not in self.VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in self.VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        self.stack[-1].children.append(data)


def safe_path(value, pattern):
    return value if value and pattern.fullmatch(value) else None


def link(node, name=None, include_image=True):
    label = name or node.text()
    path = safe_path(node.attrs.get("href"), ENTITY_PATH)
    image = safe_path(node.first(tag="img").attrs.get("src"), MEDIA_PATH) if include_image else None
    return {"name": label, **({"path": path} if path else {}), **({"image": image} if image else {})}


def spawn(card):
    head = card.first(cls="boss-spawn-map")
    result = link(head.first(tag="a"), head.text(), include_image=False)
    result["rate"] = card.first(cls="boss-spawn-rate").text()
    result["facts"] = [
        [row.first(cls="boss-spawn-meta-label").text(), row.first(cls="boss-spawn-meta-value").text()]
        for row in card.select(cls="boss-spawn-meta-row")
    ]
    return result


def loadout(section):
    groups = []
    for subtitle in section.select(tag="h3"):
        # Each gear heading is followed by its associated grid in the Wiki.
        siblings = section.children
        start = next(i for i, child in enumerate(siblings) if child is subtitle)
        grid = next((child for child in siblings[start + 1:] if isinstance(child, Element)), Element(""))
        firearms = []
        for card in grid.select(cls="boss-firearm-card"):
            gun = link(card.first(cls="boss-firearm-main"))
            gun["ammo"] = [link(a) for a in card.select(cls="boss-ammo-chip")]
            firearms.append(gun)
        items = firearms or [link(a) for a in grid.select(tag="a") if a.text()]
        if items:
            groups.append({"title": subtitle.text(), "items": items})
    return groups


def export(page):
    profile = page.first(cls="boss-profile")
    name = profile.first(tag="h1").text()
    assert name, "Boss page missing profile"
    table = page.first(cls="boss-health-panel").first(tag="table")
    health = [[row.first(tag="th").text(), row.first(tag="td").text()] for row in table.select(tag="tr")]
    sections = []
    for section in page.select(cls="boss-section"):
        title = section.first(tag="h2").text()
        fields = {
            "spawns": [spawn(card) for card in section.select(cls="boss-spawn-card")],
            "relations": [link(a, a.first(cls="boss-relation-name").text())
                          for a in section.select(cls="boss-related-boss-card")],
            "tasks": [link(a) for a in section.select(cls="boss-related-task-card")],
            "gear": loadout(section),
            "audio": [path for node in section.select(tag="audio")
                      if (path := safe_path(node.attrs.get("src") or node.first(tag="source").attrs.get("src"), MEDIA_PATH))],
            "gallery": [path for node in section.select(cls="boss-promo-grid") for img in node.select(tag="img")
                        if (path := safe_path(img.attrs.get("src"), MEDIA_PATH))],
            "aliases": [node.text() for node in section.select(cls="boss-possible-name-card")],
        }
        content = {key: value for key, value in fields.items() if value}
        if content:
            sections.append({"title": title, **content})
        else:
            print(f"{name}: no recognized data in {title!r}")
    avatar = safe_path(profile.first(cls="boss-profile-image").attrs.get("src"), MEDIA_PATH)
    return {"name": name, "avatar": avatar, "health": health, "sections": sections}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT / "build" / "wiki-boss-details")
    parser.add_argument("--fetch", action="store_true")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)

    def read(relative):
        cache = args.cache / (relative.strip("/").replace("/", "-") + ".html")
        if args.fetch:
            html = subprocess.check_output(["curl", "--fail", "--silent", "--show-error",
                                            "--retry", "2", "--max-time", "30", SITE + relative])
            cache.write_bytes(html)
        return cache.read_text(encoding="utf-8")

    index = read("/boss")
    paths = list(dict.fromkeys(re.findall(r'href="(/boss/[a-f0-9]{24})"', index)))
    assert paths, "Boss index did not include any Wiki entries"
    with ThreadPoolExecutor(max_workers=5) as pool:
        pages = list(pool.map(read, paths))
    entries = {path.rsplit("/", 1)[-1]: export(Page(html).root) for path, html in zip(paths, pages)}
    data = json.dumps({"source": SITE + "/boss", "entries": entries}, ensure_ascii=False, indent=2) + "\n"
    output = ROOT / "data" / "wiki-boss-details.json"
    if args.check:
        assert output.read_text(encoding="utf-8") == data, "Boss detail snapshot differs from source cache"
    else:
        output.write_text(data, encoding="utf-8", newline="\n")
    print(f"{len(entries)} Boss detail pages")


if __name__ == "__main__":
    main()
