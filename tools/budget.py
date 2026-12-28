#!/usr/bin/env python3
"""tools/budget.py: how many words of prose does each lesson ask the learner to read?

Counts the words the learner sees on arrival inside <main>: not code (<pre>,
.cmd command lines), <script>, <style> or <svg>, not a lesson's design note, and not the inside of a closed
<details> (its <summary> line does count, because it is visible).

A lesson over LIMIT is flagged. Only lessons listed in RECUT, the ones already
rewritten to the "Lesson size" rules in CLAUDE.md, make the exit status non-zero.

    python3 tools/budget.py
"""
import os
import re
import sys
from html.parser import HTMLParser

LIMIT = 1600
RECUT = ["pre-asm", "pre-calls", "ch0", "ch0-map", "ch0-reset", "ch1-calls", "ch1-stack", "ch1-convention", "ch1-cc",
         "ch2-boot", "ch2-sections", "ch2-linker", "ch2-make", "ch2-uart", "ch2",
         "ch3", "ch3-strings", "ch3-varargs", "ch3-numbers", "ch3-printf"]

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP_TAGS = {"pre", "script", "style", "svg"}
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link",
        "meta", "source", "track", "wbr"}


class Prose(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []          # (tag, kind) for every open element
        self.text = []

    def handle_starttag(self, tag, attrs):
        if tag in VOID:
            if tag == "br":
                self.handle_data(" ")
            return
        a = dict(attrs)
        kind = ""
        if tag == "main":
            kind = "main"
        elif tag in SKIP_TAGS or {"cmd", "design-note"} & set((a.get("class") or "").split()):
            kind = "skip"
        elif tag == "details" and "open" not in a:
            kind = "closed"
        elif tag == "summary":
            kind = "summary"
        self.stack.append((tag, kind))

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                del self.stack[i:]
                break
        if tag in {"p", "li", "td", "th", "h1", "h2", "h3", "h4", "div", "summary"}:
            self.text.append(" ")

    def visible(self):
        kinds = [k for _, k in self.stack]
        if "main" not in kinds or "skip" in kinds:
            return False
        # Inside closed folds, only the outermost fold's own summary shows.
        if "closed" in kinds:
            after = kinds[kinds.index("closed") + 1:]
            return bool(after) and after[0] == "summary"
        return True

    def handle_data(self, data):
        if self.visible():
            self.text.append(data)


def lessons():
    js = open(os.path.join(ROOT, "assets", "tutorial.js"), encoding="utf-8").read()
    for lid, href in re.findall(r"\{ id: '([^']+)',[^}]*?href: '([^']+)'", js, re.S):
        if not href.startswith("shelf/"):
            yield lid, href


def count(href):
    p = Prose()
    with open(os.path.join(ROOT, href), encoding="utf-8") as f:
        p.feed(f.read())
    # A "word" has at least one letter or digit, so lone dashes and dots don't count.
    return sum(1 for w in "".join(p.text).split() if re.search(r"\w", w))


def main():
    found, over = set(), []
    for lid, href in lessons():
        found.add(lid)
        n = count(href)
        note = ""
        if n > LIMIT:
            note = f"over by {n - LIMIT}" + ("" if lid in RECUT else " (not re-cut yet)")
            if lid in RECUT:
                over.append(lid)
        print(f"  {n:>5}  {lid:<12} {href:<22} {note}".rstrip())
    missing = [lid for lid in RECUT if lid not in found]
    print()
    if missing:
        print("RECUT names lessons that aren't in LESSONS: " + ", ".join(missing))
    if over:
        print(f"over the {LIMIT}-word budget: " + ", ".join(over))
    if over or missing:
        return 1
    print(f"budget ok: {len(RECUT)} re-cut lessons, all within {LIMIT} words")
    return 0


if __name__ == "__main__":
    sys.exit(main())
