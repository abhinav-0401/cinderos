# CinderOS

An interactive course in which you build a small operating system yourself, from the
first instruction a 32-bit RISC-V CPU runs after reset up to a shell running programs
from a filesystem you designed. It runs on QEMU's `virt` machine; the course is written
for, and every output in it was captured on, an M4 MacBook Air.

Chapters −1 to 3 are written (−1 is an optional introduction to assembly, all in the browser). `roadmap.html` shows the whole path. Chapters 0 and 1 are
written in the manner of *Crafting Interpreters*: one program that grows a few lines at a time, in
lessons of 30 to 40 minutes. Chapters 2 and 3 are still in an older, longer style.

## Opening the course

It's plain HTML, CSS and JavaScript: no build step, nothing fetched from the internet.
Serve the folder and open it in a browser:

    cd CinderOS
    python3 -m http.server 8000

then visit <http://localhost:8000/>. Opening `index.html` directly (as a `file://`
page) also works in most browsers. Progress (lessons completed, task checks ticked,
stepper exercises passed) is kept in your browser's localStorage; the course home
page can reset it.

## The toolchain

    brew install llvm lld qemu

- **llvm**: clang, a C compiler and assembler that can target RISC-V (Apple's
  `/usr/bin/clang` is built without RISC-V), plus `llvm-objdump` and `llvm-readelf`
  for looking inside what it builds. Homebrew installs it "keg-only" in
  `/opt/homebrew/opt/llvm/bin`, off your `PATH`, so the course uses `$LLVM/clang`
  with `export LLVM=/opt/homebrew/opt/llvm/bin` in `~/.zshrc`.
- **lld**: the LLVM linker, `ld.lld`. Apple's linker only handles Mach-O, macOS's
  format; the kernel is ELF.
- **qemu**: `qemu-system-riscv32`, the emulated machine. It also installs `dtc`, the
  device tree compiler, for reading the board's description of itself.

Also needed, already on macOS: `make` (GNU Make 3.81) and Python 3 (for `check.py`).
Versions used to write the course: clang and lld 21.1.5, QEMU 10.2.2, Python 3.14.
Lesson 0.1 installs all of it; `shelf/toolbox.html` shows how to check the versions.

## How check.py works

Each chapter task has an automated check, run from this folder:

    python3 check.py ch0              # os/boot.S prints X
    python3 check.py ch0-reset        # still one X, on four harts
    python3 check.py ch1-calls        # puts and putc: prints its message and stops
    python3 check.py ch1-stack        # \r\n, and sp put back where it was
    python3 check.py ch1-convention   # the console beside a putc that wrecks every t and a register
    python3 check.py ch1-cc           # the first function in C
    python3 check.py ch2-boot         # boot.S calls kmain; the other harts sleep with wfi
    python3 check.py ch2-sections     # .bss is zeroed, even when RAM holds old bytes
    python3 check.py ch2-linker       # kernel.ld: _start first, .bss edges, a stack
    python3 check.py ch2-make         # make builds, and rebuilds only what changed
    python3 check.py ch2-uart         # the banner through uart.c; volatile; headers in make
    python3 check.py ch2              # banner, then echo; booted with two harts
    python3 check.py ch3-nolibc       # memset and memcpy, with a supplied test kmain.c
    python3 check.py ch3-strings      # memset, memcpy, memmove, memcmp, strlen
    python3 check.py ch3-varargs      # kprintf's %c %s %%, arguments on the stack too
    python3 check.py ch3-numbers      # %d %u %x, built with -O0 and then -O2
    python3 check.py ch3              # all of kprintf, with a supplied test kmain.c
    python3 check.py ch3 --show-test  # print that test kmain.c
    python3 check.py ch2 --dir solutions/ch2   # check another folder

It copies `os/` to a temporary folder (your files are never touched), builds it there
(the clang command from Chapters 0 to 2.3, or `make kernel.elf`), replaces `kmain.c` with a test for
the Chapter 3 checks, boots it with
`qemu-system-riscv32 -machine virt -bios none -display none -monitor none -serial stdio`,
sends the chapter's input to the UART, collects the output and compares it byte for
byte. On a mismatch it shows the first differing line with `\r` and `\n` visible, and
a hint. Only the Python standard library is used. Set `LLVM` if your LLVM lives
elsewhere.

Lesson 0.2 has no script: you tick it yourself. The stepper exercises on the optional page
`shelf/assembly.html` are checked in the browser.

## Folder layout

    index.html, roadmap.html   course home and the whole path
    ch-1/, ch0/ … ch3/         the lessons
    shelf/                     reference: toolbox, instructions, numbers, C and memory, ELF,
                               and an optional assembly refresher with exercises
    assets/                    style.css, tutorial.js (lesson registry, highlighter,
                               progress), rvsim.js/.css (the RV32 stepper), icon.svg
    files/                     downloads used by lessons (Chapter 0's test kernel)
    os/                        YOUR kernel: empty until you start Chapter 0
    solutions/<id>/            reference solutions, complete trees that pass check.py
    check.py                   the chapter checks
    tools/verify.py            runs every check against every solution, plus broken
                               variants that must fail; prints "all good"
    tools/linkcheck.py         checks every local link and anchor in the course
    tools/weave.py             applies the lessons' snippets in order and compares the result
                               with solutions/ (Chapters 0 and 1)
    tools/budget.py            counts each lesson's prose against the 1,600-word budget
    tools/gen_isa.py           regenerates shelf/isa.html from real assembler output
    tools/test_rvsim.mjs       tests for the stepper
    sim-playground.html        the stepper on its own, for experiments

## For course authors

Rules for writing lessons are in `CLAUDE.md`. After changing `check.py` or anything in
`solutions/`, run `python3 tools/verify.py`; it must print `all good`. After changing
pages, run `python3 tools/linkcheck.py` and `python3 tools/budget.py`, and `python3 tools/weave.py`
after changing a snippet. `budget.py` only fails for
the lessons in its `RECUT` list: add a lesson's id there once it has been re-cut.
