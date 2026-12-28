#!/usr/bin/env python3
"""tools/verify.py: run every check against every reference solution.

Prints "all good" only if:
  - each solutions/<chapter> passes `check.py <chapter>`, and
  - a few deliberately broken trees FAIL their checks (so a check that
    passes everything would be caught too).

Run it after touching check.py or anything in solutions/:

    python3 tools/verify.py
"""

import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHECK = os.path.join(ROOT, "check.py")

# Each chapter's solution must pass its own check.
POSITIVE = [("ch0", "solutions/ch0"), ("ch0", "solutions/ch0-reset"), ("ch0-reset", "solutions/ch0-reset"),
            ("ch1-calls", "solutions/ch1-calls"), ("ch1-stack", "solutions/ch1-stack"),
            ("ch1-convention", "solutions/ch1-convention"), ("ch1-convention", "solutions/ch1-cc"),
            ("ch1-cc", "solutions/ch1-cc"),
            ("ch2-boot", "solutions/ch2-boot"), ("ch2-sections", "solutions/ch2-sections"),
            ("ch2-linker", "solutions/ch2-linker"), ("ch2-make", "solutions/ch2-make"),
            ("ch2-uart", "solutions/ch2-uart"), ("ch2", "solutions/ch2"),
            ("ch3-nolibc", "solutions/ch3-nolibc"), ("ch3-nolibc", "solutions/ch3"),
            ("ch3-strings", "solutions/ch3-strings"), ("ch3-strings", "solutions/ch3"),
            ("ch3-varargs", "solutions/ch3-varargs"), ("ch3-numbers", "solutions/ch3-numbers"),
            ("ch3-numbers", "solutions/ch3"), ("ch3", "solutions/ch3")]


def run_check(chapter, folder):
    proc = subprocess.run([sys.executable, CHECK, chapter, "--dir", folder],
                          cwd=ROOT, capture_output=True, text=True)
    return proc.returncode, proc.stdout + proc.stderr


def broken(base, edit):
    """Copy a solution into a temp folder and apply `edit(folder)` to break it."""
    tmp = tempfile.mkdtemp(prefix="cinder-verify-")
    for name in os.listdir(os.path.join(ROOT, base)):
        shutil.copy2(os.path.join(ROOT, base, name), tmp)
    edit(tmp)
    return tmp


NAIVE_D = """            int negative = v < 0;
            if (negative)
                v = -v;
            digits = end;
            do {
                *--digits = '0' + v % 10;
                v /= 10;
            } while (v != 0);"""


def naive_int_min(folder):
    """The obvious %d: negate the int itself, which overflows for INT_MIN."""
    replace_in(folder, "kprintf.c", "            unsigned int magnitude = v < 0 ? 0u - (unsigned int)v : (unsigned int)v;\n"
               "            digits = format_unsigned(magnitude, 10, end);", NAIVE_D)
    replace_in(folder, "kprintf.c", 'emit_field(v < 0 ? "-" : ""', 'emit_field(negative ? "-" : ""')


def replace_in(folder, filename, old, new):
    path = os.path.join(folder, filename)
    with open(path) as f:
        text = f.read()
    if old not in text:
        raise SystemExit(f"verify.py: cannot break {filename}: {old!r} not found")
    with open(path, "w") as f:
        f.write(text.replace(old, new))


NEGATIVE = [
    ("ch0", "solutions/ch0", "stores Y instead of X",
     lambda d: replace_in(d, "boot.S", "li   t1, 'X'", "li   t1, 'Y'")),
    ("ch0-reset", "solutions/ch0", "lets every hart print", lambda d: None),
    ("ch1-calls", "solutions/ch1-calls", "forgets to put ra back in puts",
     lambda d: replace_in(d, "early.S", "    mv   ra, t3\n", "")),
    ("ch1-stack", "solutions/ch1-calls", "never sends \\r", lambda d: None),
    ("ch1-stack", "solutions/ch1-stack", "never sets sp",
     lambda d: replace_in(d, "boot.S", "    li   sp, 0x80100000", "    nop")),
    ("ch1-stack", "solutions/ch1-stack", "doesn't give putc's frame back",
     lambda d: replace_in(d, "early.S", "    addi sp, sp, 16         # give it back\n", "")),
    ("ch1-stack", "solutions/ch1-stack", "gives back only half of puts's frame",
     lambda d: replace_in(d, "early.S", "    lw   ra, 12(sp)\n    addi sp, sp, 16\n", "    lw   ra, 12(sp)\n    addi sp, sp, 8\n")),
    ("ch1-convention", "solutions/ch1-convention", "keeps puts's place in t2",
     lambda d: replace_in(d, "early.S", "mv   s0, a0             # our", "mv   t2, a0             # our") or
     replace_in(d, "early.S", "lbu  a0, 0(s0)", "lbu  a0, 0(t2)") or replace_in(d, "early.S", "addi s0, s0, 1", "addi t2, t2, 1")),
    ("ch1-convention", "solutions/ch1-convention", "uses s1 in puthex without putting it back",
     lambda d: replace_in(d, "early.S", "    lw   s1, 4(sp)\n", "")),
    ("ch1-cc", "solutions/ch1-cc", "passes the number in the wrong register",
     lambda d: replace_in(d, "boot.S", "mv   a1, s0", "mv   a2, s0")),
    ("ch2-boot", "solutions/ch2-boot", "parks the other harts without wfi",
     lambda d: replace_in(d, "boot.S", "    wfi                     # sleep until an interrupt (none are on yet)\n", "")),
    ("ch2-boot", "solutions/ch2-boot", "lets every hart run kmain",
     lambda d: replace_in(d, "boot.S", "bnez t0, park", "nop")),
    ("ch2-sections", "solutions/ch2-sections", "never stores the zeros",
     lambda d: replace_in(d, "boot.S", "    sw   zero, 0(t0)\n", "")),
    ("ch2-sections", "solutions/ch2-boot", "has no counter and no zeroing loop", lambda d: None),
    ("ch2-linker", "solutions/ch2-linker", "leaves .text.boot to chance",
     lambda d: replace_in(d, "kernel.ld", "        *(.text.boot)         /* boot.S first, so _start is at 0x80000000 */\n", "")),
    ("ch2-linker", "solutions/ch2-sections", "has no linker script", lambda d: None),
    ("ch2-make", "solutions/ch2-make", "has no rule for .S files",
     lambda d: replace_in(d, "Makefile", "%.o: %.S\n\t$(CC) $(CFLAGS) -c -o $@ $<\n", "")),
    ("ch2-uart", "solutions/ch2-uart", "forgets volatile",
     lambda d: replace_in(d, "uart.c", "static volatile unsigned char *const uart = (volatile unsigned char *)",
                          "static unsigned char *const uart = (unsigned char *)")),
    ("ch2-uart", "solutions/ch2-uart", "doesn't tell make about headers",
     lambda d: replace_in(d, "Makefile", "%.o: %.c $(HEADERS)", "%.o: %.c")),
    ("ch2", "solutions/ch2", "does not park other harts",
     lambda d: replace_in(d, "boot.S", "bnez t0, park", "nop")),
    ("ch2", "solutions/ch2", "echoes Return as a bare \\r",
     lambda d: replace_in(d, "kmain.c", "if (c == '\\r')", "if (0)")),
    ("ch2", "solutions/ch2", "forgets the \\r before \\n",
     lambda d: replace_in(d, "uart.c", "uart_putc('\\r');", ";")),
    ("ch3-nolibc", "solutions/ch3-nolibc", "has a memset that ignores c",
     lambda d: replace_in(d, "kstring.c", "*d++ = (unsigned char)c;", "*d++ = 0;")),
    ("ch3-nolibc", "solutions/ch2", "has no kstring.c", lambda d: None),
    ("ch3-strings", "solutions/ch3-strings", "memmove always copies forwards",
     lambda d: replace_in(d, "kstring.c", "if (d < s) {", "if (1) {")),
    ("ch3-strings", "solutions/ch3-strings", "memcmp compares signed chars",
     lambda d: replace_in(d, "kstring.c", "const unsigned char *p = a;\n    const unsigned char *q = b;",
                          "const signed char *p = a;\n    const signed char *q = b;")),
    ("ch3-strings", "solutions/ch3-strings", "memset returns the end pointer",
     lambda d: replace_in(d, "kstring.c", "        n--;\n    }\n    return dst;\n}\n\nvoid *memcpy",
                          "        n--;\n    }\n    return d;\n}\n\nvoid *memcpy")),
    ("ch3-varargs", "solutions/ch3-varargs", "dereferences a NULL %s",
     lambda d: replace_in(d, "kprintf.c", 's = "(null)";', ";")),
    ("ch3-varargs", "solutions/ch3-varargs", "hides unknown conversions",
     lambda d: replace_in(d, "kprintf.c", "while (start <= p)", "while (0)")),
    ("ch3-numbers", "solutions/ch3-numbers", "negates INT_MIN as an int", naive_int_min),
    ("ch3-numbers", "solutions/ch3-numbers", "prints %x in decimal",
     lambda d: replace_in(d, "kprintf.c", "digits = format_unsigned(va_arg(ap, unsigned int), 16, end);",
                          "digits = format_unsigned(va_arg(ap, unsigned int), 10, end);")),
    ("ch3", "solutions/ch3", "negates INT_MIN as an int", naive_int_min),
    ("ch3", "solutions/ch3", "prints nothing for zero (while instead of do-while)",
     lambda d: (replace_in(d, "kprintf.c", "    do {\n        *--p = digits", "    while (value != 0) {\n        *--p = digits"),
                replace_in(d, "kprintf.c", "} while (value != 0);", "}"))),
    ("ch3", "solutions/ch3", "dereferences a NULL %s",
     lambda d: replace_in(d, "kprintf.c", 's = "(null)";', ";")),
    ("ch3", "solutions/ch3", "memmove always copies forwards",
     lambda d: replace_in(d, "kstring.c", "if (d < s) {", "if (1) {")),
]


def main():
    failures = []
    for chapter, folder in POSITIVE:
        code, out = run_check(chapter, folder)
        status = "pass" if code == 0 else "FAIL"
        print(f"  {status}  check.py {chapter} --dir {folder}")
        if code != 0:
            failures.append(f"{chapter} on {folder}:\n{out}")

    for chapter, base, what, edit in NEGATIVE:
        tmp = broken(base, edit)
        try:
            code, out = run_check(chapter, tmp)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        status = "caught" if code != 0 else "MISSED"
        print(f"  {status}  check.py {chapter} on a tree that {what}")
        if code == 0:
            failures.append(f"{chapter}: a tree that {what} passed, but should fail:\n{out}")

    # Solutions must not leave build products behind.
    for _, folder in POSITIVE:
        for name in os.listdir(os.path.join(ROOT, folder)):
            if name.endswith(".o") or name.endswith(".elf"):
                failures.append(f"{folder}/{name} is a build product: run make clean")

    # os/ belongs to the learner: only its README may be there.
    extra = [n for n in os.listdir(os.path.join(ROOT, "os")) if n != "README.md" and not n.startswith(".")]
    if extra:
        failures.append("os/ must contain only README.md (it is the learner's kernel), found: " + ", ".join(extra))

    print()
    if failures:
        for f in failures:
            print(f)
            print()
        print("NOT all good")
        return 1
    print("all good")
    return 0


if __name__ == "__main__":
    sys.exit(main())
