# os/: your kernel

This folder is yours. Everything you build in the course goes here, typed by you:

- Chapter 0: `boot.S`, the four-instruction test that prints `X`.
- Chapter 2: `boot.S` (rewritten), `kernel.ld`, `Makefile`, `kmain.c`, `uart.h`, `uart.c`.
- Chapter 3: `kstring.h`, `kstring.c`, `kprintf.h`, `kprintf.c`.

Start at Chapter 0 (`ch0/index.html` in the course). Check your work from the course
folder (one level up) with:

    python3 check.py ch0        # or ch2, ch3-strings, ch3

`check.py` copies this folder somewhere temporary before building, so it never
changes your files. Reference solutions are in `../solutions/<chapter>/`, but try the
hints in each lesson first.
