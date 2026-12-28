#!/usr/bin/env python3
"""tools/weave.py: do the lessons' snippets, applied in order, give exactly the solution files?

A snippet is a <script type="text/x-code"> with data-weave and data-title (the file):
  new      creates the file          append   goes at the end, after a blank line
  replace  the whole file, new contents (for a file the lesson rewrites from the top)
  in       goes inside. The data-dim lines are existing code that locates it. Lines between them that
           the snippet leaves out are removed, and data-cut="n" says how many there should be.
           A snippet that only removes lines marks the place: data-gap="3", after its line 3.
Each lesson starts from the files the one before it left. A lesson in LESSONS with no woven
snippets changes nothing and has no solution folder. A lesson's solution folder is solutions/<id>,
unless LESSONS names another (lesson 3.1 has the id ch3, but solutions/ch3 is the end of Chapter 3).

    python3 tools/weave.py                        # check every lesson
    python3 tools/weave.py ch1-stack 3 DIR        # write the kernel as it is after snippet 3 of
                                                  # that lesson into DIR (0: as the lesson finds it)
"""
import html
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# In teaching order. Add a lesson here when it is rewritten.
LESSONS = [("ch0", "ch0/index.html"), ("ch0-map", "ch0/map.html"), ("ch0-reset", "ch0/reset.html"),
           ("ch1-calls", "ch1/index.html"), ("ch1-stack", "ch1/stack.html"),
           ("ch1-convention", "ch1/convention.html"), ("ch1-cc", "ch1/compiler.html"),
           ("ch2-boot", "ch2/boot.html"), ("ch2-sections", "ch2/sections.html"),
           ("ch2-linker", "ch2/linker.html"), ("ch2-make", "ch2/make.html"),
           ("ch2-uart", "ch2/uart.html"), ("ch2", "ch2/echo.html"),
           ("ch3", "ch3/nolibc.html", "ch3-nolibc"), ("ch3-strings", "ch3/strings.html"),
           ("ch3-varargs", "ch3/varargs.html"), ("ch3-numbers", "ch3/numbers.html"),
           ("ch3-printf", "ch3/printf.html", "ch3")]
PAGES = {l[0]: l[1] for l in LESSONS}
FOLDERS = {l[0]: (l[2] if len(l) > 2 else l[0]) for l in LESSONS}


def snippets(lesson):
    page = open(os.path.join(ROOT, PAGES[lesson]), encoding="utf-8").read()
    for tag, body in re.findall(r'<script type="text/x-code"([^>]*)>(.*?)</script>', page, flags=re.S):
        a = {k: html.unescape(v) for k, v in re.findall(r'data-(\w+)="([^"]*)"', tag)}
        if "weave" in a:
            yield a, body.strip("\n").rstrip().split("\n")


def dims(spec):
    out = set()
    for part in filter(None, spec.split(",")):
        lo, _, hi = part.partition("-")
        out |= set(range(int(lo), int(hi or lo) + 1))
    return out


def find(old, line, start, where):
    for i in range(start, len(old)):
        if old[i] == line:
            return i
    raise SystemExit(f"{where}: no such line to anchor on: {line!r}")


def apply(files, a, lines, where):
    name, how = a["title"].removeprefix("os/"), a["weave"]
    if how == "new":
        assert name not in files, f"{where}: {name} exists already"
        files[name] = lines
        return
    if how == "replace":
        assert name in files, f"{where}: there's no {name} to replace"
        files[name] = lines
        return
    old = files[name]
    if how == "append":
        files[name] = old + [""] + lines
        return
    dim, cut = dims(a.get("dim", "")), int(a.get("cut", 0))
    gaps = dims(a.get("gap", ""))
    anchors = [(n, l) for n, l in enumerate(lines, 1) if n in dim]
    pos = None
    # Every run of dim lines must exist, in order. Try each place the first one occurs.
    for start in (i for i, l in enumerate(old) if l == anchors[0][1]):
        spots, at = [start], start
        ok = True
        for (n0, _), (n, l) in zip(anchors, anchors[1:]):
            at += 1
            if n != n0 + 1 or n0 in gaps:
                while at < len(old) and old[at] != l:
                    at += 1
            if at >= len(old) or old[at] != l:
                ok = False
                break
            spots.append(at)
        if ok:
            pos = spots
            break
    if pos is None:
        raise SystemExit(f"{where}: the dim lines aren't in {name} in that order")
    gone = sum(1 for l in old[pos[0]:pos[-1] + 1] if l) - sum(1 for _, l in anchors if l)
    if gone != cut:
        raise SystemExit(f"{where}: removes {gone} lines but says {cut}")
    files[name] = old[:pos[0]] + lines + old[pos[-1] + 1:]


def weave(lesson, upto=None):
    """The files after a lesson (or after its first `upto` snippets), with all earlier lessons applied."""
    files = {}
    for lid in PAGES:
        for i, (a, lines) in enumerate(snippets(lid), 1):
            if lid == lesson and upto is not None and i > upto:
                break
            apply(files, a, lines, f"{lid} snippet {i}")
        if lid == lesson:
            return files
    raise SystemExit(f"no lesson called {lesson}")


def main():
    if len(sys.argv) == 4:
        for name, lines in weave(sys.argv[1], int(sys.argv[2])).items():
            open(os.path.join(sys.argv[3], name), "w", encoding="utf-8").write("\n".join(lines) + "\n")
        return 0
    bad = 0
    for lid in PAGES:
        n = sum(1 for _ in snippets(lid))
        if not n:
            print(f"{lid}: no snippets, the kernel stays as it was")
            continue
        files = weave(lid)
        folder = os.path.join(ROOT, "solutions", FOLDERS[lid])
        for name in sorted(set(files) | set(f for f in os.listdir(folder) if not f.startswith("."))):
            path = os.path.join(folder, name)
            want = open(path, encoding="utf-8").read() if os.path.exists(path) else None
            if name not in files or "\n".join(files[name]) + "\n" != want:
                bad += 1
                print(f"{lid} ({FOLDERS[lid]})/{name}: the snippets don't add up to the solution")
        print(f"{lid}: {n} snippets, {', '.join(files)}")
    print("weave FAILED" if bad else "weave ok")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
