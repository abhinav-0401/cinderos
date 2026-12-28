#!/usr/bin/env python3
"""tools/linkcheck.py: check every local link and anchor in the course.

  - every href/src in every page points to a file that exists;
  - every #anchor exists as an id in the target page;
  - every instruction name in tutorial.js's ISA set has an entry on shelf/isa.html;
  - every <code class="i">name</code> names an instruction in that set;
  - every lesson in LESSONS points to an existing page whose body has that lesson id.

Prints "links ok" or the problems. Standard library only.
"""
import os, re, sys
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP_DIRS = {"solutions", "os", "tools", "files", ".git", "node_modules"}


class Page(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.ids, self.links, self.icode = set(), [], []
        self.body_lesson = None
        self._in_i = False
        self._buf = ""

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if "id" in a:
            self.ids.add(a["id"])
        for k in ("href", "src"):
            if k in a and a[k]:
                self.links.append(a[k])
        if tag == "body":
            self.body_lesson = a.get("data-lesson")
        if tag == "code" and "i" in (a.get("class") or "").split():
            self._in_i, self._buf = True, ""

    def handle_endtag(self, tag):
        if tag == "code" and self._in_i:
            self.icode.append(self._buf.strip())
            self._in_i = False

    def handle_data(self, data):
        if self._in_i:
            self._buf += data


def pages():
    for d, dirs, files in os.walk(ROOT):
        dirs[:] = [x for x in dirs if x not in SKIP_DIRS]
        for f in files:
            if f.endswith(".html"):
                yield os.path.join(d, f)


def parse(path, cache={}):
    if path not in cache:
        p = Page()
        with open(path, encoding="utf-8") as fh:
            p.feed(fh.read())
        cache[path] = p
    return cache[path]


def main():
    problems = []
    js = open(os.path.join(ROOT, "assets", "tutorial.js"), encoding="utf-8").read()
    m = re.search(r"const ISA = new Set\(\((.*?)\)\.split", js, re.S)
    isa = set(" ".join(re.findall(r"'([^']*)'", m.group(1))).split())
    isa_page = parse(os.path.join(ROOT, "shelf", "isa.html"))
    for name in sorted(isa):
        if name.lower().replace(".", "-") not in isa_page.ids:
            problems.append(f"shelf/isa.html has no entry for {name}")

    for path in pages():
        rel = os.path.relpath(path, ROOT)
        page = parse(path)
        for link in page.links:
            if re.match(r"^(https?:|mailto:|data:|javascript:)", link):
                continue
            target, _, anchor = link.partition("#")
            tpath = path if target == "" else os.path.normpath(os.path.join(os.path.dirname(path), target))
            if not os.path.exists(tpath):
                problems.append(f"{rel}: link to missing file {link}")
                continue
            if anchor and tpath.endswith(".html") and anchor not in parse(tpath).ids:
                problems.append(f"{rel}: no id '{anchor}' in {os.path.relpath(tpath, ROOT)}")
        for name in page.icode:
            if name not in isa:
                problems.append(f"{rel}: <code class=\"i\">{name}</code> is not in the ISA set")

    for lid, href in re.findall(r"\{ id: '([^']+)',[^}]*?href: '([^']+)'", js, re.S):
        p = os.path.join(ROOT, href)
        if not os.path.exists(p):
            problems.append(f"LESSONS: {lid} points to missing {href}")
        elif parse(p).body_lesson != lid:
            problems.append(f"LESSONS: {href} has data-lesson={parse(p).body_lesson!r}, expected {lid!r}")

    if problems:
        print("\n".join(problems))
        print(f"\n{len(problems)} problem(s)")
        return 1
    print("links ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
