#!/usr/bin/env python3
"""check.py: build your kernel, boot it in QEMU, and compare what it prints.

    python3 check.py ch0              # checks os/boot.S (Chapter 0)
    python3 check.py ch0-reset        # the same kernel on four harts: still one X
    python3 check.py ch1-calls        # prints its message and stops
    python3 check.py ch1-stack        # \\r\\n, and sp put back where it was
    python3 check.py ch1-convention   # your console beside a putc that wrecks t and a registers
    python3 check.py ch1-cc           # the first function in C
    python3 check.py ch2-boot         # 2.1: boot.S calls kmain, and spare harts sleep
    python3 check.py ch2-sections     # 2.2: .bss is zeroed, even in RAM full of old values
    python3 check.py ch2-linker       # 2.3: kernel.ld decides the layout, whatever the file order
    python3 check.py ch2-make         # 2.4: make builds it, and rebuilds only what changed
    python3 check.py ch2-uart         # 2.5: the banner, through your UART driver
    python3 check.py ch2              # 2.6: the banner, then echo
    python3 check.py ch3-nolibc       # 3.1: memset and memcpy, with a test kmain
    python3 check.py ch3-strings      # 3.2: all five string functions, with a test kmain
    python3 check.py ch3-varargs      # 3.3: kprintf with %c %s %%
    python3 check.py ch3-numbers      # 3.4: kprintf with %d %u %x
    python3 check.py ch3              # 3.5: all of kprintf, and the string functions again
    python3 check.py ch3 --show-test  # print the test kmain.c a check uses (ch3-* only)
    python3 check.py ch2 --dir solutions/ch2

How it works, in order:
  1. Copy your folder into a temporary folder, so nothing in os/ is touched.
  2. Build it there (up to lesson 2.3: the clang command from the lesson; from 2.4: `make kernel.elf`).
  3. Boot it: qemu-system-riscv32 -machine virt -bios none -display none
     -monitor none -serial stdio. With plain `stdio`, bytes we send reach your
     UART unchanged (with `mon:stdio`, Ctrl-A would be swallowed by QEMU's monitor).
  4. Send the chapter's input to the UART, read everything the UART prints for a
     few seconds, then stop QEMU (or let it power itself off, in ch3).
  5. Compare with the expected output, byte for byte, and explain any difference.

Only the Python standard library is used.
"""

import argparse
import os
import re
import resource
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.abspath(__file__))

# ---------------------------------------------------------------- tools

def _find_llvm():
    """Where clang lives: $LLVM if set, else Homebrew (Mac), else apt.llvm.org (Linux), else PATH."""
    if os.environ.get("LLVM"):
        return os.environ["LLVM"]
    for d in ["/opt/homebrew/opt/llvm/bin", "/usr/lib/llvm-21/bin"]:
        if os.path.exists(os.path.join(d, "clang")):
            return d
    found = shutil.which("clang")
    return os.path.dirname(found) if found else "/opt/homebrew/opt/llvm/bin"


LLVM_BIN = _find_llvm()
CLANG = os.path.join(LLVM_BIN, "clang")
READELF = os.path.join(LLVM_BIN, "llvm-readelf")
OBJDUMP = os.path.join(LLVM_BIN, "llvm-objdump")
QEMU = shutil.which("qemu-system-riscv32") or "/opt/homebrew/bin/qemu-system-riscv32"

ARCH_FLAGS = ["--target=riscv32-unknown-elf", "-march=rv32ima_zicsr", "-mabi=ilp32"]

# ---------------------------------------------------------------- output helpers

USE_COLOUR = sys.stdout.isatty() and os.environ.get("NO_COLOR") is None


def colour(code, text):
    return f"\033[{code}m{text}\033[0m" if USE_COLOUR else text


def ok(text):
    print(colour("32;1", text))


def bad(text):
    print(colour("31;1", text))


def dim(text):
    print(colour("2", text))


def visible(data: bytes) -> str:
    """Show bytes so that \\r, \\n and other control bytes are visible."""
    out = []
    for b in data:
        if b == 0x0D:
            out.append("\\r")
        elif b == 0x0A:
            out.append("\\n")
        elif b == 0x09:
            out.append("\\t")
        elif 0x20 <= b < 0x7F:
            out.append(chr(b))
        else:
            out.append(f"\\x{b:02x}")
    return "".join(out)


def split_lines(data: bytes):
    """Split after every \\n, keeping the line endings, so they can be shown."""
    lines, cur = [], bytearray()
    for b in data:
        cur.append(b)
        if b == 0x0A:
            lines.append(bytes(cur))
            cur = bytearray()
    if cur:
        lines.append(bytes(cur))
    return lines


def show_diff(expected: bytes, got: bytes):
    """Print the first differing line in context, with control bytes visible."""
    exp_lines, got_lines = split_lines(expected), split_lines(got)
    first = None
    for i in range(max(len(exp_lines), len(got_lines))):
        e = exp_lines[i] if i < len(exp_lines) else None
        g = got_lines[i] if i < len(got_lines) else None
        if e != g:
            first = i
            break
    if first is None:
        return
    print()
    print("Line by line (\\r and \\n shown; ✓ = matches, ✗ = first difference):")
    lo = max(0, first - 3)
    hi = min(max(len(exp_lines), len(got_lines)), first + 4)
    for i in range(lo, hi):
        e = exp_lines[i] if i < len(exp_lines) else None
        g = got_lines[i] if i < len(got_lines) else None
        mark = "✓" if e == g else "✗"
        if e == g:
            dim(f"  {mark} line {i + 1:>2}: {visible(e)}")
        else:
            print(f"  {mark} line {i + 1:>2}:")
            print("      expected: " + (colour("32", visible(e)) if e is not None else colour("2", "(nothing: output should have ended)")))
            print("      got:      " + (colour("31", visible(g)) if g is not None else colour("2", "(nothing: output stopped here)")))
            if e is not None and g is not None:
                col = next((k for k in range(min(len(e), len(g))) if e[k] != g[k]), min(len(e), len(g)))
                print(f"      first difference at byte {col + 1} of the line")
    if hi < max(len(exp_lines), len(got_lines)):
        dim("  ...")


# ---------------------------------------------------------------- build

def fail_build(cmd, proc, hint):
    bad("✗ The build failed.")
    print("Command: " + " ".join(cmd))
    text = (proc.stdout or "") + (proc.stderr or "")
    print(text.rstrip())
    if hint:
        print()
        print("Hint: " + hint)
    sys.exit(1)


def check_tools():
    missing = []
    if not os.path.exists(CLANG):
        missing.append(f"clang not found at {CLANG} (Mac: brew install llvm. Linux: see WINDOWS.md. Or set LLVM=/path/to/llvm/bin)")
    if not shutil.which("ld.lld") and not os.path.exists(os.path.join(LLVM_BIN, "ld.lld")):
        missing.append("ld.lld not found (Mac: brew install lld. Linux: apt install lld-21)")
    if not os.path.exists(QEMU):
        missing.append("qemu-system-riscv32 not found (Mac: brew install qemu. Linux: apt install qemu-system-misc)")
    if missing:
        bad("✗ Missing tools:")
        for m in missing:
            print("  - " + m)
        print("Chapter 0 shows how to install and check each one.")
        sys.exit(2)


def copy_tree(src, dst):
    for name in os.listdir(src):
        if name.startswith("."):
            continue
        s = os.path.join(src, name)
        if os.path.isfile(s):
            # Leave out build products: we rebuild everything from source.
            if name.endswith(".o") or name.endswith(".elf"):
                continue
            shutil.copy2(s, os.path.join(dst, name))


def build_ch0(work):
    if not os.path.exists(os.path.join(work, "boot.S")):
        bad("✗ There is no boot.S in your folder.")
        print("Chapter 0's task: write boot.S in os/ (or pass --dir).")
        sys.exit(1)
    cmd = [CLANG, *ARCH_FLAGS, "-nostdlib", "-fuse-ld=lld",
           "-Wl,-Ttext=0x80000000", "-o", "kernel.elf", "boot.S"]
    proc = subprocess.run(cmd, cwd=work, capture_output=True, text=True)
    if proc.returncode != 0:
        if re.search(r"undefined symbol: (puts|report|kmain)", proc.stderr or ""):
            fail_build(cmd, proc, "This check is for Chapter 0 and builds boot.S by itself. Yours has moved on: "
                       "use the check named in the lesson you're doing.")
        fail_build(cmd, proc, "Read the first error line: it names the file and line. "
                   "'unknown instruction' usually means a typo in a mnemonic or register name.")
    dim("built: " + " ".join(os.path.basename(c) if c == CLANG else c for c in cmd))


def build_ch1(work, files=("boot.S", "early.S"), quiet=False):
    """The command from Chapter 1: boot.S first, then the early console, then report.c if there is one."""
    for name in files:
        if not os.path.exists(os.path.join(work, name)):
            bad(f"✗ There is no {name} in your folder.")
            print("The lesson creates it. (Or pass --dir to check another folder.)")
            sys.exit(1)
    if os.path.exists(os.path.join(work, "Makefile")) or os.path.exists(os.path.join(work, "kmain.c")):
        print("Your kernel has reached Chapter 2, so its boot.S isn't the one this check expects.")
        print("Use the check named in the lesson you're doing (ch2-boot for lesson 2.1), or --dir for an older copy.")
        sys.exit(1)
    cmd = [CLANG, *ARCH_FLAGS, "-ffreestanding", "-O2", "-nostdlib", "-fuse-ld=lld",
           "-Wl,-Ttext=0x80000000", "-o", "kernel.elf", *files]
    proc = subprocess.run(cmd, cwd=work, capture_output=True, text=True)
    if proc.returncode != 0:
        hint = ("Read the first error line: it names the file and line. "
                "'unknown instruction' usually means a typo in a mnemonic or register name.")
        m = re.search(r"undefined symbol: (\w+)", proc.stderr or "")
        if m:
            hint = (f"Nobody defines {m[1]}, or it's defined in a file that keeps it private. "
                    f"Is the label spelt right, and is there a `.globl {m[1]}` above it?")
        fail_build(cmd, proc, hint)
    if not quiet:
        dim("built: " + " ".join(os.path.basename(c) if c == CLANG else c for c in cmd))


def build_make(work):
    if not os.path.exists(os.path.join(work, "Makefile")):
        bad("✗ There is no Makefile in your folder.")
        print("Lesson 2.4 writes one: `make` must build kernel.elf.")
        sys.exit(1)
    cmd = ["make", "kernel.elf"]
    proc = subprocess.run(cmd, cwd=work, capture_output=True, text=True)
    if proc.returncode != 0:
        hint = None
        text = (proc.stdout or "") + (proc.stderr or "")
        if "undefined symbol: memset" in text or "undefined symbol: memcpy" in text:
            hint = ("clang emitted a call to memset or memcpy, and nothing defines it. "
                    "Lesson 3.1 explains why: kstring.c must define both.")
        elif "undefined symbol" in text:
            hint = ("The linker could not find a function or symbol. Check its spelling, "
                    "and that the file defining it is in the folder (the Makefile builds every .c and .S).")
        elif "missing separator" in text:
            hint = "make needs a real Tab (not spaces) at the start of every recipe line."
        fail_build(cmd, proc, hint)
    dim("built: make kernel.elf")
    if not os.path.exists(os.path.join(work, "kernel.elf")):
        bad("✗ make succeeded but produced no kernel.elf.")
        sys.exit(1)


def build_early(work, files, ldflag, quiet=False, note=None):
    """Lessons 2.1 to 2.3: one clang command, as typed in the lesson, before the Makefile."""
    for name in files:
        if not os.path.exists(os.path.join(work, name)):
            bad(f"✗ There is no {name} in your folder.")
            print("The lesson creates it. (Or pass --dir to check another folder.)")
            sys.exit(1)
    if os.path.exists(os.path.join(work, "Makefile")):
        print("Your kernel has a Makefile, so it has reached lesson 2.4 or later.")
        print("Use the check named in the lesson you're doing (for example ch2-make), or --dir for an older copy.")
        sys.exit(1)
    cmd = [CLANG, *ARCH_FLAGS, "-ffreestanding", "-O2", "-nostdlib", "-fuse-ld=lld",
           ldflag, "-o", "kernel.elf", *files]
    proc = subprocess.run(cmd, cwd=work, capture_output=True, text=True)
    if proc.returncode != 0:
        text = proc.stderr or ""
        hint = "Read the first error line: it names the file and line."
        m = re.search(r"undefined symbol: (\w+)", text)
        if m and m[1] in ("__stack_top", "__bss_end"):
            hint = (f"{m[1]} comes from kernel.ld. Up to lesson 2.2 the kernel uses lld's own symbols "
                    "(__bss_start and _end) and li sp, 0x80100000. Use the check for the lesson you're doing.")
        elif m:
            hint = (f"Nobody defines {m[1]}. Is it spelt the same in both files, and is there a "
                    f"`.globl {m[1]}` above the label if it's in assembly?")
        elif "cannot find linker script" in text or "unable to open" in text:
            hint = "This check links with -T kernel.ld. Is kernel.ld in the folder?"
        fail_build(cmd, proc, hint)
    if not quiet:
        dim("built: " + " ".join(os.path.basename(c) if c == CLANG else c for c in cmd))
        if note:
            dim(note)


def make_quietly(work, target="kernel.elf"):
    """Run make again and return its output, to see what it chose to rebuild."""
    proc = subprocess.run(["make", target], cwd=work, capture_output=True, text=True)
    return proc.returncode, (proc.stdout or "") + (proc.stderr or "")


def sections(work):
    """{name: (address, size, type)} from llvm-readelf -S."""
    out = subprocess.run([READELF, "-S", "--wide", "kernel.elf"], cwd=work, capture_output=True, text=True).stdout
    found = {}
    for m in re.finditer(r"\]\s+(\.\S+)\s+(\w+)\s+([0-9a-f]{8})\s+[0-9a-f]+\s+([0-9a-f]+)", out):
        found[m[1]] = (int(m[3], 16), int(m[4], 16), m[2])
    return found


def symbol(work, name):
    """The value of a symbol in kernel.elf, or None."""
    out = subprocess.run([READELF, "-s", "--wide", "kernel.elf"], cwd=work, capture_output=True, text=True).stdout
    m = re.search(r"^\s*\d+:\s+([0-9a-f]{8})\s+\d+\s+\w+\s+\w+\s+\w+\s+\S+\s+" + re.escape(name) + r"$", out, re.M)
    return int(m[1], 16) if m else None


def run_with_junk(work, smp=2, timeout=2.0):
    """Boot with every byte of .bss set to 0xab first, the way a reset leaves old values behind."""
    bss = sections(work).get(".bss")
    if not bss or bss[1] == 0:
        return None
    with open(os.path.join(work, "junk.bin"), "wb") as f:
        f.write(b"\xab" * ((bss[1] + 3) // 4 * 4))
    out, _ = run_qemu(work, smp=smp, timeout=timeout,
                      extra=["-device", f"loader,file=junk.bin,addr=0x{bss[0]:08x}"])
    dim(f"ran it with -smp {smp}, and .bss (0x{bss[0]:08x}, {bss[1]} bytes) full of 0xab before the first instruction")
    return out


# ---------------------------------------------------------------- run

def run_qemu(work, stdin_bytes=b"", smp=1, timeout=4.0, expect_len=None, extra=()):
    """Boot kernel.elf and return (output bytes, exited_by_itself)."""
    cmd = [QEMU, "-machine", "virt", "-bios", "none", "-display", "none",
           "-monitor", "none", "-serial", "stdio", "-smp", str(smp),
           "-kernel", "kernel.elf", *extra]
    proc = subprocess.Popen(cmd, cwd=work, stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if stdin_bytes:
        # QEMU only takes bytes from the pipe when the UART has room for them,
        # so sending everything at once is safe: it waits in the pipe.
        proc.stdin.write(stdin_bytes)
        proc.stdin.flush()
    proc.stdin.close()

    out = bytearray()
    deadline = time.monotonic() + timeout
    settle = None          # once we have enough output, wait a little for extra bytes
    exited = False
    fd = proc.stdout.fileno()
    while True:
        now = time.monotonic()
        if now >= deadline or (settle is not None and now >= settle):
            break
        ready, _, _ = select.select([fd], [], [], 0.05)
        if ready:
            chunk = os.read(fd, 4096)
            if not chunk:
                exited = True
                break
            out += chunk
            if expect_len is not None and len(out) >= expect_len and settle is None:
                settle = time.monotonic() + 0.4
        elif proc.poll() is not None:
            exited = True
            break

    if proc.poll() is None:
        proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
    else:
        exited = True
    # Drain anything left after the process ended.
    try:
        rest = proc.stdout.read()
        if rest:
            out += rest
    except Exception:
        pass
    return bytes(out), exited and proc.returncode == 0


# ---------------------------------------------------------------- chapters

CH2_INPUT = b"hi there\rsecond line\r"
CH2_EXPECTED = (b"CinderOS booted. Type and I will echo.\r\n"
                b"hi there\r\nsecond line\r\n")

CH3_TEST_KMAIN = r'''/* kmain.c supplied by check.py for Chapter 3. It replaces your kmain.c
   (in a temporary copy of your folder) and calls your kprintf, your string
   functions and your uart_putc. Then it powers QEMU off. */
#include <limits.h>
#include <stddef.h>
#include "kprintf.h"
#include "kstring.h"
#include "uart.h"

struct record {
    int id;
    char name[24];
    unsigned int flags[6];
};

static void show_bytes(const char *label, const char *buf, int n)
{
    kprintf("%s", label);
    for (int i = 0; i < n; i++)
        uart_putc(buf[i]);
    uart_putc('\n');
}

static int sign(int v)
{
    return v < 0 ? -1 : v > 0 ? 1 : 0;
}

void kmain(void)
{
    kprintf("== kprintf\n");
    kprintf("01 [%d]\n", 0);
    kprintf("02 [%d]\n", 42);
    kprintf("03 [%d]\n", -42);
    kprintf("04 [%d]\n", INT_MIN);
    kprintf("05 [%d]\n", INT_MAX);
    kprintf("06 [%d]\n", -1);
    kprintf("07 [%u]\n", 0u);
    kprintf("08 [%u]\n", UINT_MAX);
    kprintf("09 [%u]\n", 3000000000u);
    kprintf("10 [%x]\n", 0u);
    kprintf("11 [%x]\n", 255u);
    kprintf("12 [%x]\n", 0xdeadbeefu);
    kprintf("13 [%x]\n", (unsigned int)-1);
    kprintf("14 [%08x]\n", 0xbeefu);
    kprintf("15 [%08x]\n", 0xdeadbeefu);
    kprintf("16 [%5d]\n", 42);
    kprintf("17 [%-5d]\n", 42);
    kprintf("18 [%05d]\n", 42);
    kprintf("19 [%05d]\n", -42);
    kprintf("20 [%-05d]\n", 42);
    kprintf("21 [%2d]\n", 12345);
    kprintf("22 [%010u]\n", UINT_MAX);
    kprintf("23 [%c]\n", 'A');
    kprintf("24 [%3c]\n", 'B');
    kprintf("25 [%-3c]\n", 'C');
    kprintf("26 [%s]\n", "hello");
    kprintf("27 [%5s]\n", "ab");
    kprintf("28 [%-5s]\n", "ab");
    kprintf("29 [%s]\n", "");
    kprintf("30 [%s]\n", (char *)NULL);
    kprintf("31 [%8s]\n", (char *)NULL);
    kprintf("32 [%%]\n");
    kprintf("33 [100%%]\n");
    kprintf("34 [%p]\n", (void *)0x80000000u);
    kprintf("35 [%p]\n", (void *)0x1234u);
    kprintf("36 [%p]\n", (void *)NULL);
    kprintf("37 [%12p]\n", (void *)0xabcu);
    kprintf("38 [%s=%d (0x%x)%c]\n", "answer", 42, 42u, '!');
    kprintf("39 [%d %u %x %c %s]\n", -7, 7u, 0x7u, '7', "seven");
    kprintf("40 [%q]\n");
    kprintf("41 no conversions at all\n");

    kprintf("== strings\n");
    kprintf("42 strlen(\"\")=%u strlen(\"CinderOS\")=%u\n",
            (unsigned int)strlen(""), (unsigned int)strlen("CinderOS"));

    char buf[12];
    memset(buf, '.', 10);
    void *r = memset(buf + 2, 'z', 5);
    show_bytes("43 memset: ", buf, 10);
    kprintf("44 memset returns dst: %s\n", r == buf + 2 ? "yes" : "no");

    char src[] = "0123456789";
    memset(buf, '.', 10);
    r = memcpy(buf, src, 6);
    show_bytes("45 memcpy: ", buf, 10);
    kprintf("46 memcpy returns dst: %s\n", r == buf ? "yes" : "no");

    char m1[] = "abcdefgh";
    r = memmove(m1 + 2, m1, 6);
    show_bytes("47 memmove up:   ", m1, 8);
    char m2[] = "abcdefgh";
    memmove(m2, m2 + 2, 6);
    show_bytes("48 memmove down: ", m2, 8);
    kprintf("49 memmove returns dst: %s\n", r == m1 + 2 ? "yes" : "no");

    kprintf("50 memcmp: %d %d %d %d %d\n",
            sign(memcmp("abc", "abd", 3)),
            sign(memcmp("abc", "abc", 3)),
            sign(memcmp("abd", "abc", 3)),
            sign(memcmp("ab\x80", "ab\x01", 3)),
            sign(memcmp("xyz", "abc", 0)));

    /* These two lines make clang call memcpy and memset by itself. */
    struct record a = { 7, "ember", { 1, 2, 3, 4, 5, 6 } };
    struct record b = a;
    unsigned int zeros[40] = { 0 };
    kprintf("51 struct copy: id=%d name=%s flags[5]=%u\n", b.id, b.name, b.flags[5]);
    kprintf("52 zeroed array: %u %u\n", zeros[0], zeros[39]);

    kprintf("== done\n");

    /* Power off: write 0x5555 to QEMU's test device at 0x100000 (see the memory map, Chapter 0). */
    *(volatile unsigned int *)0x100000 = 0x5555;
    for (;;)
        ;
}
'''

CH3_EXPECTED_TEXT = """== kprintf
01 [0]
02 [42]
03 [-42]
04 [-2147483648]
05 [2147483647]
06 [-1]
07 [0]
08 [4294967295]
09 [3000000000]
10 [0]
11 [ff]
12 [deadbeef]
13 [ffffffff]
14 [0000beef]
15 [deadbeef]
16 [   42]
17 [42   ]
18 [00042]
19 [-0042]
20 [42   ]
21 [12345]
22 [4294967295]
23 [A]
24 [  B]
25 [C  ]
26 [hello]
27 [   ab]
28 [ab   ]
29 []
30 [(null)]
31 [  (null)]
32 [%]
33 [100%]
34 [0x80000000]
35 [0x00001234]
36 [0x00000000]
37 [  0x00000abc]
38 [answer=42 (0x2a)!]
39 [-7 7 7 7 seven]
40 [%q]
41 no conversions at all
== strings
42 strlen("")=0 strlen("CinderOS")=8
43 memset: ..zzzzz...
44 memset returns dst: yes
45 memcpy: 012345....
46 memcpy returns dst: yes
47 memmove up:   ababcdef
48 memmove down: cdefghgh
49 memmove returns dst: yes
50 memcmp: -1 0 1 1 0
51 struct copy: id=7 name=ember flags[5]=6
52 zeroed array: 0 0
== done
"""
CH3_EXPECTED = CH3_EXPECTED_TEXT.replace("\n", "\r\n").encode()

CH3_HINTS = {
    "04": "INT_MIN has no positive twin in 32 bits: -(-2147483648) overflows. Turn the value "
          "into an unsigned magnitude first (0u - (unsigned)v), then print digits from that.",
    "01": "Zero must still print one digit. A while (v != 0) loop prints nothing for 0; "
          "a do { ... } while (v != 0) loop prints \"0\".",
    "19": "With the 0 flag, the zeros go between the sign and the digits: \"-0042\", not \"00-42\".",
    "20": "When both - and 0 are given, - wins: pad with spaces on the right.",
    "30": "A NULL %s must print (null) instead of reading address 0.",
    "34": "%p prints 0x followed by exactly 8 hex digits, zero-padded.",
    "40": "An unknown conversion like %q is printed unchanged: the % and the letter.",
    "47": "memmove with the destination above the source must copy backwards, last byte first.",
    "48": "memmove with the destination below the source must copy forwards.",
    "50": "memcmp compares bytes as unsigned char: 0x80 is bigger than 0x01.",
    "51": "A struct copy calls your memcpy: check it copies all n bytes.",
    "52": "An = { 0 } initialiser calls your memset.",
}


CH3S_TEST_KMAIN = r"""/* kmain.c supplied by `check.py ch3-strings`. It replaces your kmain.c
   (in a temporary copy of your folder) and tests your five string functions
   using only uart_putc and uart_puts. Then it powers QEMU off. */
#include <stddef.h>
#include "kstring.h"
#include "uart.h"

struct record {
    int id;
    char name[24];
    unsigned int flags[6];
};

/* A tiny number printer, so this test does not need kprintf. */
static void put_uint(unsigned int v)
{
    char buf[12];
    char *p = buf + sizeof buf;
    *--p = '\0';
    do {
        *--p = (char)('0' + v % 10);
        v /= 10;
    } while (v != 0);
    uart_puts(p);
}

static void put_sign(int v)
{
    uart_puts(v < 0 ? "-1" : v > 0 ? "1" : "0");
}

static void show_bytes(const char *label, const char *buf, int n)
{
    uart_puts(label);
    for (int i = 0; i < n; i++)
        uart_putc(buf[i]);
    uart_putc('\n');
}

static void yes_no(const char *label, int ok)
{
    uart_puts(label);
    uart_puts(ok ? "yes\n" : "no\n");
}

void kmain(void)
{
    uart_puts("== strings\n");
    uart_puts("01 strlen(\"\")=");
    put_uint((unsigned int)strlen(""));
    uart_puts(" strlen(\"CinderOS\")=");
    put_uint((unsigned int)strlen("CinderOS"));
    uart_putc('\n');

    char buf[12];
    memset(buf, '.', 10);
    void *r = memset(buf + 2, 'z', 5);
    show_bytes("02 memset: ", buf, 10);
    yes_no("03 memset returns dst: ", r == buf + 2);
    memset(buf, 0x1ff, 1);
    yes_no("04 memset uses only the low byte of c: ", (unsigned char)buf[0] == 0xff);

    char src[] = "0123456789";
    memset(buf, '.', 10);
    r = memcpy(buf, src, 6);
    show_bytes("05 memcpy: ", buf, 10);
    yes_no("06 memcpy returns dst: ", r == buf);
    r = memcpy(buf, src, 0);
    show_bytes("07 memcpy of 0 bytes: ", buf, 10);

    char m1[] = "abcdefgh";
    r = memmove(m1 + 2, m1, 6);
    show_bytes("08 memmove up:   ", m1, 8);
    char m2[] = "abcdefgh";
    memmove(m2, m2 + 2, 6);
    show_bytes("09 memmove down: ", m2, 8);
    yes_no("10 memmove returns dst: ", r == m1 + 2);

    uart_puts("11 memcmp: ");
    put_sign(memcmp("abc", "abd", 3));
    uart_putc(' ');
    put_sign(memcmp("abc", "abc", 3));
    uart_putc(' ');
    put_sign(memcmp("abd", "abc", 3));
    uart_putc(' ');
    put_sign(memcmp("ab\x80", "ab\x01", 3));
    uart_putc(' ');
    put_sign(memcmp("xyz", "abc", 0));
    uart_putc('\n');

    /* These two lines make clang call memcpy and memset by itself. */
    struct record a = { 7, "ember", { 1, 2, 3, 4, 5, 6 } };
    struct record b = a;
    unsigned int zeros[40] = { 0 };
    uart_puts("12 struct copy: name=");
    uart_puts(b.name);
    uart_puts(" flags[5]=");
    put_uint(b.flags[5]);
    uart_putc('\n');
    uart_puts("13 zeroed array: ");
    put_uint(zeros[0]);
    uart_putc(' ');
    put_uint(zeros[39]);
    uart_putc('\n');
    uart_puts("== done\n");

    /* Power off: write 0x5555 to QEMU's test device at 0x100000 (see the memory map, Chapter 0). */
    *(volatile unsigned int *)0x100000 = 0x5555;
    for (;;)
        ;
}
"""

CH3S_EXPECTED = """== strings
01 strlen("")=0 strlen("CinderOS")=8
02 memset: ..zzzzz...
03 memset returns dst: yes
04 memset uses only the low byte of c: yes
05 memcpy: 012345....
06 memcpy returns dst: yes
07 memcpy of 0 bytes: 012345....
08 memmove up:   ababcdef
09 memmove down: cdefghgh
10 memmove returns dst: yes
11 memcmp: -1 0 1 1 0
12 struct copy: name=ember flags[5]=6
13 zeroed array: 0 0
== done
""".replace("\n", "\r\n").encode()

CH3S_HINTS = {
    "01": "strlen counts bytes up to, but not including, the terminating zero.",
    "02": "memset(dst, c, n) stores the byte c into exactly n bytes starting at dst.",
    "03": "memset must return its first argument, dst.",
    "04": "memset stores (unsigned char)c: only the low 8 bits of c.",
    "05": "memcpy copies exactly n bytes from src to dst.",
    "06": "memcpy must return its first argument, dst.",
    "07": "memcpy with n == 0 must copy nothing (watch out for a loop that runs before testing n).",
    "08": "memmove with the destination above the source must copy backwards, last byte first.",
    "09": "memmove with the destination below the source must copy forwards.",
    "10": "memmove must return its first argument, dst.",
    "11": "memcmp compares bytes as unsigned char (0x80 is bigger than 0x01), and n == 0 means equal.",
    "12": "A struct copy calls your memcpy: check it copies all n bytes.",
    "13": "An = { 0 } initialiser calls your memset.",
}


CH3N_TEST_KMAIN = r"""/* kmain.c supplied by `check.py ch3-nolibc`. It replaces your kmain.c
   (in a temporary copy of your folder) and tests your memset and memcpy,
   using only uart_putc and uart_puts. Then it powers QEMU off. */
#include <stddef.h>
#include "kstring.h"
#include "uart.h"

struct record {
    int id;
    char name[24];
    unsigned int flags[6];
};

/* A small number printer, so this test needs nothing else of yours. */
static void put_uint(unsigned int v)
{
    char buf[12];
    char *p = buf + sizeof buf;
    *--p = '\0';
    do {
        *--p = (char)('0' + v % 10);
        v /= 10;
    } while (v != 0);
    uart_puts(p);
}

static void show_bytes(const char *label, const char *buf, int n)
{
    uart_puts(label);
    for (int i = 0; i < n; i++)
        uart_putc(buf[i]);
    uart_putc('\n');
}

static void yes_no(const char *label, int ok)
{
    uart_puts(label);
    uart_puts(ok ? "yes\n" : "no\n");
}

void kmain(void)
{
    uart_puts("== memset and memcpy\n");
    char buf[12];
    memset(buf, '.', 10);
    void *r = memset(buf + 2, 'z', 5);
    show_bytes("01 memset: ", buf, 10);
    yes_no("02 memset returns dst: ", r == buf + 2);
    memset(buf, 0x1ff, 1);
    yes_no("03 memset uses only the low byte of c: ", (unsigned char)buf[0] == 0xff);

    char src[] = "0123456789";
    memset(buf, '.', 10);
    r = memcpy(buf, src, 6);
    show_bytes("04 memcpy: ", buf, 10);
    yes_no("05 memcpy returns dst: ", r == buf);
    memcpy(buf, src + 6, 0);
    show_bytes("06 memcpy of 0 bytes: ", buf, 10);

    /* These two lines make clang call memcpy and memset by itself. */
    struct record a = { 7, "ember", { 1, 2, 3, 4, 5, 6 } };
    struct record b = a;
    unsigned int zeros[40] = { 0 };
    uart_puts("07 struct copy: name=");
    uart_puts(b.name);
    uart_puts(" flags[5]=");
    put_uint(b.flags[5]);
    uart_putc('\n');
    uart_puts("08 zeroed array: ");
    put_uint(zeros[0]);
    uart_putc(' ');
    put_uint(zeros[39]);
    uart_putc('\n');
    uart_puts("== done\n");

    /* Power off: write 0x5555 to QEMU's test device at 0x100000 (lesson 0.2). */
    *(volatile unsigned int *)0x100000 = 0x5555;
    for (;;)
        ;
}
"""

CH3N_EXPECTED = """== memset and memcpy
01 memset: ..zzzzz...
02 memset returns dst: yes
03 memset uses only the low byte of c: yes
04 memcpy: 012345....
05 memcpy returns dst: yes
06 memcpy of 0 bytes: 012345....
07 struct copy: name=ember flags[5]=6
08 zeroed array: 0 0
== done
""".replace("\n", "\r\n").encode()

CH3N_HINTS = {
    "01": "memset(dst, c, n) stores the byte c into exactly n bytes, starting at dst.",
    "02": "memset must return its first argument, dst.",
    "03": "memset stores (unsigned char)c: only the low 8 bits of c.",
    "04": "memcpy copies exactly n bytes from src to dst.",
    "05": "memcpy must return its first argument, dst.",
    "06": "memcpy with n == 0 must copy nothing. Test n before the first copy, not after.",
    "07": "This struct copy is a call to your memcpy that clang wrote. Does it copy all n bytes?",
    "08": "This = { 0 } is a call to your memset that clang wrote.",
}


CH3V_TEST_KMAIN = r"""/* kmain.c supplied by `check.py ch3-varargs`. It replaces your kmain.c
   (in a temporary copy of your folder) and calls your kprintf with %c, %s
   and %%. Then it powers QEMU off. */
#include <stddef.h>
#include "kprintf.h"

void kmain(void)
{
    kprintf("== kprintf with %%c %%s %%%%\n");
    kprintf("01 [%c]\n", 'A');
    kprintf("02 [%s]\n", "hello");
    kprintf("03 [%s]\n", "");
    kprintf("04 [%s]\n", (char *)NULL);
    kprintf("05 [%%]\n");
    kprintf("06 [100%%]\n");
    kprintf("07 [%s=%c%c]\n", "answer", '4', '2');
    kprintf("08 [%q]\n");
    kprintf("09 no conversions at all\n");
    /* More arguments than registers: the last ones arrive on the stack. */
    kprintf("10 [%s %s %s %s %s %s %s %s %s]\n",
            "one", "two", "three", "four", "five", "six", "seven", "eight", "nine");
    kprintf("11 [%c%c%c%c%c%c%c%c%c%c]\n", 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j');
    kprintf("== done\n");

    /* Power off: write 0x5555 to QEMU's test device at 0x100000 (lesson 0.2). */
    *(volatile unsigned int *)0x100000 = 0x5555;
    for (;;)
        ;
}
"""

CH3V_EXPECTED = """== kprintf with %c %s %%
01 [A]
02 [hello]
03 []
04 [(null)]
05 [%]
06 [100%]
07 [answer=42]
08 [%q]
09 no conversions at all
10 [one two three four five six seven eight nine]
11 [abcdefghij]
== done
""".replace("\n", "\r\n").encode()

CH3V_HINTS = {
    "01": "A char arrives as an int: fetch it with va_arg(ap, int), then print it as a char.",
    "04": "A NULL %s must print (null), instead of reading from address 0.",
    "05": "%% prints one %, and takes no argument.",
    "08": "An unknown conversion like %q is printed as it is: the % and the letter.",
    "10": "The first seven arguments after fmt come in a1 to a7, the rest on the stack. va_arg finds "
          "them all, as long as each va_arg names the type that was passed.",
    "11": "The first seven arguments after fmt come in a1 to a7, the rest on the stack. Fetch each char with va_arg(ap, int).",
}


CH3D_TEST_KMAIN = r"""/* kmain.c supplied by `check.py ch3-numbers`. It replaces your kmain.c
   (in a temporary copy of your folder) and calls your kprintf with %d, %u
   and %x. Then it powers QEMU off. */
#include <limits.h>
#include "kprintf.h"

void kmain(void)
{
    kprintf("== kprintf with %%d %%u %%x\n");
    kprintf("01 [%d]\n", 0);
    kprintf("02 [%d]\n", 42);
    kprintf("03 [%d]\n", -42);
    kprintf("04 [%d]\n", INT_MIN);
    kprintf("05 [%d]\n", INT_MAX);
    kprintf("06 [%d]\n", -1);
    kprintf("07 [%u]\n", 0u);
    kprintf("08 [%u]\n", UINT_MAX);
    kprintf("09 [%u]\n", 3000000000u);
    kprintf("10 [%x]\n", 0u);
    kprintf("11 [%x]\n", 255u);
    kprintf("12 [%x]\n", 0xdeadbeefu);
    kprintf("13 [%x]\n", (unsigned int)-1);
    kprintf("14 [%s=%d (0x%x)%c]\n", "answer", 42, 42u, '!');
    kprintf("15 [%d %u %x %c %s]\n", -7, 7u, 0x7u, '7', "seven");
    kprintf("== done\n");

    /* Power off: write 0x5555 to QEMU's test device at 0x100000 (lesson 0.2). */
    *(volatile unsigned int *)0x100000 = 0x5555;
    for (;;)
        ;
}
"""

CH3D_EXPECTED = """== kprintf with %d %u %x
01 [0]
02 [42]
03 [-42]
04 [-2147483648]
05 [2147483647]
06 [-1]
07 [0]
08 [4294967295]
09 [3000000000]
10 [0]
11 [ff]
12 [deadbeef]
13 [ffffffff]
14 [answer=42 (0x2a)!]
15 [-7 7 7 7 seven]
== done
""".replace("\n", "\r\n").encode()

CH3D_HINTS = {
    "01": "Zero must still print one digit. A while (value != 0) loop prints nothing for 0; "
          "a do { ... } while (value != 0) loop prints \"0\".",
    "04": "INT_MIN has no positive twin in 32 bits: -(-2147483648) overflows, and what happens next is "
          "undefined, so it can differ between -O0 and -O2. Turn the value into an unsigned magnitude "
          "first (0u - (unsigned int)v), then print digits from that.",
    "07": "Zero must still print one digit: use do { ... } while.",
    "08": "%u fetches an unsigned int, so the largest value is 4294967295.",
    "09": "%u fetches an unsigned int. As an int, 3000000000 would be negative.",
    "11": "%x uses base 16 and the lower-case digits a to f.",
    "13": "%x prints the unsigned value: -1 is ffffffff.",
}


def hint_from(table, expected: bytes, got: bytes):
    exp_lines, got_lines = split_lines(expected), split_lines(got)
    for i, e in enumerate(exp_lines):
        g = got_lines[i] if i < len(got_lines) else None
        if e != g:
            tag = e[:2].decode(errors="replace")
            if tag in table:
                return table[tag]
            if g is None:
                return ("Output stopped early. Your kernel may have crashed or hung on this case: "
                        "run `make run` with a kmain that prints just this line, or `make dump` "
                        "and look for an infinite loop.")
            return None
    return None


def compare(chapter, expected, got, exited_ok, extra_hint=None):
    if got == expected:
        ok(f"✓ PASS {chapter}: the output matches, byte for byte.")
        print(f"Tick \"check.py {chapter} passed\" under the task in the lesson to record it.")
        return True
    bad(f"✗ FAIL {chapter}: the output is different from what was expected.")
    if not got:
        print("Your kernel printed nothing at all.")
    elif got.replace(b"\r\n", b"\n") == expected.replace(b"\r\n", b"\n"):
        print("The text is right but the line endings differ: every '\\n' must go out as \"\\r\\n\".")
        print("uart_putc should send '\\r' before each '\\n' (Chapter 2).")
    show_diff(expected, got)
    if extra_hint:
        print()
        print("Hint: " + extra_hint)
    return False


def check_ch0(src):
    with tempfile.TemporaryDirectory(prefix="cinder-ch0-") as work:
        copy_tree(src, work)
        build_ch0(work)
        out, _ = run_qemu(work, expect_len=1, timeout=3)
        dim("ran: qemu-system-riscv32 -machine virt -bios none ... -kernel kernel.elf")
        if out == b"X":
            ok("✓ PASS ch0: your kernel wrote X to the UART.")
            print('Tick "check.py ch0 passed" under the task in the lesson to record it.')
            return True
        if out.startswith(b"X") and out[1:].strip() == b"":
            ok("✓ PASS ch0: your kernel wrote X to the UART (plus some whitespace, which is fine).")
            return True
        bad("✗ FAIL ch0: expected the single byte X, got: " + (visible(out) if out else "(nothing)"))
        if not out:
            print("Hints, most likely first:")
            print("  - Is the store a byte store (sb) to exactly 0x10000000?")
            print("  - Is _start the first thing in the file, so it lands at 0x80000000?")
            print("    QEMU's reset ROM jumps to 0x80000000 no matter what the ELF entry says.")
            print("  - Run with -d in_asm -D trace.txt and read trace.txt: did your code run at all?")
        elif out.count(b"X") > 1:
            print("Hint: X came out more than once. After the store, the hart must loop on itself (j hang),")
            print("not run on into whatever bytes follow your code.")
        return False


def check_ch0_reset(src):
    with tempfile.TemporaryDirectory(prefix="cinder-ch0r-") as work:
        copy_tree(src, work)
        build_ch0(work)
        out, _ = run_qemu(work, smp=4, timeout=1.5)
        dim("ran: qemu-system-riscv32 -machine virt -bios none -smp 4 ... -kernel kernel.elf")
        if out == b"X":
            ok("✓ PASS ch0-reset: four harts started, and one of them spoke.")
            print('Tick "check.py ch0-reset passed" under the task in the lesson to record it.')
            return True
        bad("✗ FAIL ch0-reset: expected a single X, got: " + (visible(out[:60]) if out else "(nothing)"))
        if out.count(b"X") > 1:
            print("Hint: more than one hart got through. At the top of _start, read mhartid and send")
            print("every hart whose number isn't 0 to hang.")
        elif not out:
            print("Hint: nobody printed. Is the branch bnez (go to hang if NOT zero), and not beqz?")
        return False


# ---- Chapter 1: the early console

def greeting(work):
    """The text after the hello: label in the learner's boot.S, as bytes."""
    with open(os.path.join(work, "boot.S"), encoding="utf-8") as f:
        m = re.search(r'^\s*hello:\s*\.(?:asciz|string)\s+"((?:[^"\\]|\\.)*)"', f.read(), re.M)
    if not m:
        bad('✗ No message found in boot.S: this check looks for the label hello: and an .asciz "..." after it.')
        print("(With .ascii, there's no zero byte at the end. The challenge in lesson 1.1 is about that.)")
        sys.exit(1)
    return m[1].encode().decode("unicode_escape").encode("latin-1")


def passed(check, text):
    ok(f"✓ PASS {check}: {text}")
    print(f'Tick "check.py {check} passed" under the task in the lesson to record it.')
    return True


def check_message(check, work, want_cr):
    """Boot the learner's own kernel. Returns True if it prints its message and then stops."""
    hello = greeting(work)
    files = ["boot.S", "early.S"] + (["report.c"] if os.path.exists(os.path.join(work, "report.c")) else [])
    build_ch1(work, files)
    out, _ = run_qemu(work, timeout=3.5)     # long enough to cross 126 MiB of RAM and meet the device tree
    dim("ran: qemu-system-riscv32 -machine virt -bios none ... -kernel kernel.elf")
    got = out.replace(b"\r\n", b"\n")
    rest = got[len(hello):] if got.startswith(hello) else None
    if rest is not None and re.fullmatch(rb"((device tree: )?[0-9a-f]{8}\n)?", rest):
        if want_cr and b"\n" in hello and b"\r\n" not in out:
            bad(f"✗ FAIL {check}: the message is right, but \\n went out without a \\r in front of it.")
            print("Hint: when putc is given '\\n', it should call itself with '\\r' first.")
            return False
        return True
    bad(f"✗ FAIL {check}: expected {visible(hello)} and then silence.")
    print("Got: " + (visible(out[:160]) + (" ..." if len(out) > 160 else "") if out else "(nothing)"))
    if not out:
        print("Hint: nothing came out. Run it with -d int -D traps.txt and read the first line of the log.")
        print("If tval is fffffffc, sp was never set. Also check that boot.S comes first in the build command.")
    elif b"riscv-virtio" in out:
        print("Hint: puts printed the message and couldn't stop. Its ret goes to the address in ra, and the last")
        print("call to putc changed ra. Save ra before the first call, and put it back before ret.")
    elif out.count(b"\n") > 20:
        print("Hint: blank lines for ever means the outer putc returned into the middle of itself.")
        print("Does each call have its own frame, and does the epilogue undo exactly what the prologue did?")
    return False


def test_boot(calls):
    """A boot.S that calls the learner's functions and checks what they left in sp and the s registers.

    calls: (function, argument as assembly, name to print) triples. It prints its findings with a
    loop of its own, so that a broken putc can't garble them."""
    sregs = [f"s{i}" for i in range(12)]
    a = ["    .text", "    .globl _start", "_start:", "    csrr t0, mhartid", "    bnez t0, stop",
         "    li   sp, 0x80100000"]
    a += [f"    li   {r}, {0x5a000000 + i * 0x1111}" for i, r in enumerate(sregs)]
    strings = ['good: .asciz "all put back\\n"']
    for n, (fn, load, shown) in enumerate(calls):
        a += [f"    {load}", f"    call {fn}"]
        want = [("sp", "0x80100000")] + [(r, str(0x5a000000 + i * 0x1111)) for i, r in enumerate(sregs)]
        for r, v in want:
            a += [f"    li   t0, {v}", f"    la   t1, w{n}_{r}", f"    bne  {r}, t0, say"]
            strings.append(f'w{n}_{r}: .asciz "\\nCHANGED {r} by {shown}\\n"')
    a += ["    la   t1, good", "say:", "    li   t0, 0x10000000", "1:  lbu  t2, 0(t1)", "    beqz t2, stop",
          "    sb   t2, 0(t0)", "    addi t1, t1, 1", "    j    1b", "stop:", "    j    stop",
          "    .section .rodata", *strings, 'text1: .asciz "one\\n"', 'text2: .asciz "two\\n"']
    return a


def run_test_boot(check, work, lines, expected):
    with open(os.path.join(work, "boot.S"), "w") as f:
        f.write("\n".join(lines) + "\n")
    build_ch1(work, ["boot.S", "early.S"], quiet=True)
    out, _ = run_qemu(work, timeout=1.5)
    dim("then called your functions from a test boot.S")
    if out == expected + b"all put back\n":
        return True
    m = re.search(rb"CHANGED (\w+) by ([^\n]+)", out)
    if m:
        reg, by = m[1].decode(), m[2].decode()
        bad(f"✗ FAIL {check}: {reg} was different after a call to {by}.")
        if reg == "sp":
            print("Hint: whatever the prologue takes from sp, the epilogue must give back, on every way out.")
        else:
            print(f"Hint: a function that uses {reg} must store the old value in its frame first, and load it back before ret.")
        return False
    bad(f"✗ FAIL {check}: expected your functions to print {visible(expected)}")
    print("Got: " + (visible(out[:160]) + (" ..." if len(out) > 160 else "") if out else "(nothing)"))
    return False


def check_ch1_calls(src):
    with tempfile.TemporaryDirectory(prefix="cinder-ch1-") as work:
        copy_tree(src, work)
        return check_message("ch1-calls", work, False) and passed("ch1-calls", "it said its piece, and stopped.")


def check_ch1_stack(src):
    with tempfile.TemporaryDirectory(prefix="cinder-ch1-") as work:
        copy_tree(src, work)
        if not check_message("ch1-stack", work, True):
            return False
        boot = test_boot([("puts", "la   a0, text1", "puts"), ("puts", "la   a0, text2", "puts")])
        return (run_test_boot("ch1-stack", work, boot, b"one\r\ntwo\r\n")
                and passed("ch1-stack", "the lines end properly, and sp came back to where it was."))


HOSTILE_PUTC = """
# Added by check.py: does what your putc does, then wrecks every register the convention lets it.
    .text
    .globl putc
putc:
    addi sp, sp, -16
    sw   ra, 12(sp)
    call real_putc
""" + "".join(f"    li   {r}, 0xdeadbeef\n" for r in
              [f"t{i}" for i in range(7)] + [f"a{i}" for i in range(8)]) + """    lw   ra, 12(sp)
    addi sp, sp, 16
    ret
"""


def make_putc_hostile(work):
    path = os.path.join(work, "early.S")
    with open(path, encoding="utf-8") as f:
        text = f.read()
    text = re.sub(r"^(\s*\.globl\s+)putc\b", r"\1real_putc", text, flags=re.M)
    text = re.sub(r"^(\s*)putc:", r"\1real_putc:", text, flags=re.M)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text + HOSTILE_PUTC)


def check_ch1_convention(src):
    with tempfile.TemporaryDirectory(prefix="cinder-ch1-") as work:
        copy_tree(src, work)
        if not check_message("ch1-convention", work, True):
            return False
        with open(os.path.join(work, "early.S"), encoding="utf-8") as f:
            if not re.search(r"^\s*puthex:", f.read(), re.M):
                bad("✗ FAIL ch1-convention: there's no puthex in early.S.")
                return False
        make_putc_hostile(work)
        boot = test_boot([("puts", "la   a0, text1", "puts"),
                          ("puthex", "li   a0, 0x01234567", "puthex"), ("puthex", "li   a0, 0x89abcdef", "puthex"),
                          ("puthex", "li   a0, 0", "puthex"), ("putc", "li   a0, '\\n'", "putc")])
        if run_test_boot("ch1-convention", work, boot, b"one\r\n0123456789abcdef00000000\r\n"):
            return passed("ch1-convention", "nothing was lost, even beside a putc that wrecks all it may.")
        print("In this test, every t and a register holds rubbish after each call to putc. If a function prints")
        print("one character and then goes wrong, it's keeping something in one of those across the call.")
        return False


def check_ch1_cc(src):
    with tempfile.TemporaryDirectory(prefix="cinder-ch1-") as work:
        copy_tree(src, work)
        hello = greeting(work).replace(b"\n", b"\r\n")
        build_ch1(work, ["boot.S", "early.S", "report.c"])
        out, _ = run_qemu(work, timeout=3)
        dim("ran: qemu-system-riscv32 -machine virt -bios none ... -kernel kernel.elf")
        right = rb"[^\r\n]+: 87e00000\r\n"
        if out.startswith(hello) and re.fullmatch(right, out[len(hello):]):
            # Right, or lucky? Again, with a putc that wrecks every t and a register.
            make_putc_hostile(work)
            build_ch1(work, ["boot.S", "early.S", "report.c"], quiet=True)
            out, _ = run_qemu(work, timeout=1.5)
            dim("ran it again with a putc that wrecks every t and a register")
            if not re.fullmatch(right, out[len(hello):]):
                bad("✗ FAIL ch1-cc: the output is right, but only by luck.")
                print("With a putc that wrecks the t and a registers, it became: " + visible(out[:160]))
                print("Hint: report takes the name in a0 and the number in a1, and boot.S must keep the device tree's")
                print("address in s0 while it calls puts.")
                return False
            return passed("ch1-cc", "boot.S called C, and C called the early console.")
        return compare("ch1-cc", hello + b"device tree: 87e00000\r\n", out, True,
                       None if b"87e00000" in out else
                       "The number should be the a1 that the ROM left. Is it saved in s0 before anything is called, "
                       "and moved to a1 just before call report?")


# ---- Chapter 2, lessons 2.1 to 2.5

EARLY_FILES = ["boot.S", "early.S", "report.c", "kmain.c"]
BANNER = b"CinderOS booted. Type and I will echo.\r\n"


def cpu_seconds():
    r = resource.getrusage(resource.RUSAGE_CHILDREN)
    return r.ru_utime + r.ru_stime


def check_ch2_boot(src):
    with tempfile.TemporaryDirectory(prefix="cinder-ch2-") as work:
        copy_tree(src, work)
        build_early(work, EARLY_FILES, "-Wl,-Ttext=0x80000000")
        one, _ = run_qemu(work, smp=1, timeout=1.5)
        before = cpu_seconds()
        two, _ = run_qemu(work, smp=2, timeout=2.0)
        cpu = cpu_seconds() - before
        dim("ran it with one hart, then for 2 seconds with two")
        if not one:
            bad("✗ FAIL ch2-boot: the kernel printed nothing.")
            print("Hint: is boot.S first in the command, is sp set before call kmain, and does kmain call puts?")
            return False
        if two != one:
            bad("✗ FAIL ch2-boot: with two harts the output changed.")
            print("One hart:  " + visible(one[:160]))
            print("Two harts: " + visible(two[:160]))
            print("Hint: only hart 0 may go on to kmain. The first two lines of _start send the others to park.")
            return False
        if cpu > 1.0:
            bad(f"✗ FAIL ch2-boot: the output is right, but QEMU used {cpu:.1f} s of CPU time in 2 seconds.")
            print("After kmain returns, the harts should sleep, not spin.")
            print("Hint: does park start with wfi, and does every hart that isn't running kmain end up there?")
            return False
        return passed("ch2-boot", f"kmain ran once, then the harts slept ({cpu:.2f} s of CPU in 2 s).")


def starts_once(check, out):
    """Lessons 2.2 to 2.4: the kernel's last line must report 00000001, and nothing may be printed twice."""
    lines = split_lines(out or b"")
    if lines and re.fullmatch(rb"[^\r\n]*: 00000001\r\n", lines[-1]) and len(set(lines)) == len(lines):
        return True
    bad(f"✗ FAIL {check}: expected the last line to end in \": 00000001\".")
    print("Got: " + (visible(out[:200]) if out else "(nothing)"))
    if out and b"abababa" in out:
        print("Hint: the check filled .bss with 0xab bytes before the kernel started, and the counter kept them.")
        print("boot.S must zero .bss, from its first byte to its end, before it calls kmain.")
    elif out and len(set(lines)) != len(lines):
        print("Hint: a line appeared twice. The check uses two harts: only hart 0 may run kmain.")
    elif out:
        print("Hint: kmain should add 1 to starts, print its line, then call report(\"starts\", starts).")
    else:
        print("Hint: nothing came out. Run it with -d int -D traps.txt and read the first line of traps.txt.")
        print("A store fault with tval 00000000 means the zeroing loop started at address 0.")
    return False


def check_ch2_sections(src):
    with tempfile.TemporaryDirectory(prefix="cinder-ch2-") as work:
        copy_tree(src, work)
        build_early(work, EARLY_FILES, "-Wl,-Ttext=0x80000000")
        out = run_with_junk(work)
        if out is None:
            bad("✗ FAIL ch2-sections: kernel.elf has no .bss section.")
            print("Hint: lesson 2.2 adds a global with no starting value to kmain.c: unsigned int starts;")
            return False
        return starts_once("ch2-sections", out) and passed(
            "ch2-sections", "starts came out as 1, though .bss was full of old bytes.")


NO_GLOBALS_KMAIN = """/* kmain.c supplied by check.py: a kernel with no global variables, so .bss is empty. */
void puts(const char *text);

void kmain(void)
{
    puts("no globals here\\n");
}
"""


def check_layout(check, work):
    """The parts of the layout that kernel.ld decides."""
    start = symbol(work, "_start")
    if start != 0x80000000:
        bad(f"✗ FAIL {check}: _start is at " + (f"{start:08x}" if start is not None else "no address") + ", not 80000000.")
        print("Hint: put boot.S's code in .section .text.boot, and list *(.text.boot) first inside .text in kernel.ld.")
        return False
    heads = subprocess.run([READELF, "-l", "--wide", "kernel.elf"], cwd=work, capture_output=True, text=True).stdout
    for m in re.finditer(r"^\s*LOAD\s+0x[0-9a-f]+\s+0x([0-9a-f]+)", heads, re.M):
        if int(m[1], 16) < 0x80000000:
            bad(f"✗ FAIL {check}: kernel.elf asks QEMU to load something at {m[1]}, outside RAM.")
            print("Hint: kernel.ld should set . = 0x80000000; before the first section.")
            return False
    top, end = symbol(work, "__stack_top"), symbol(work, "__bss_end")
    if top is None or end is None or symbol(work, "__bss_start") is None:
        bad(f"✗ FAIL {check}: kernel.ld must define __bss_start, __bss_end and __stack_top.")
        return False
    if top % 16 or top - end < 4096:
        bad(f"✗ FAIL {check}: __stack_top is {top:08x}, and .bss ends at {end:08x}.")
        print("Hint: the stack's top must be a multiple of 16, with room for the stack below it (the lesson sets aside 16 KiB).")
        return False
    return True


def check_ch2_linker(src):
    with tempfile.TemporaryDirectory(prefix="cinder-ch2-") as work:
        copy_tree(src, work)
        if not os.path.exists(os.path.join(work, "kernel.ld")):
            bad("✗ There is no kernel.ld in your folder.")
            print("Lesson 2.3 writes it.")
            sys.exit(1)
        build_early(work, ["kmain.c", "boot.S", "early.S", "report.c"], "-Wl,-T,kernel.ld",
                    note="(kmain.c comes first on purpose: kernel.ld should make the order not matter)")
        if not check_layout("ch2-linker", work):
            return False
        if not starts_once("ch2-linker", run_with_junk(work)):
            return False
        with open(os.path.join(work, "kmain.c"), "w") as f:
            f.write(NO_GLOBALS_KMAIN)
        build_early(work, EARLY_FILES, "-Wl,-T,kernel.ld", quiet=True)
        out, _ = run_qemu(work, timeout=1.5)
        dim("then again with a kmain that has no globals at all, so .bss is empty")
        if out != b"no globals here\r\n":
            bad("✗ FAIL ch2-linker: with an empty .bss, the kernel printed " + (visible(out[:120]) if out else "nothing") + ".")
            print("Hint: kernel.ld must define __bss_start and __bss_end even when no file has a .bss. Define them")
            print("inside the .bss output section, as the lesson does, not with lld's own names.")
            return False
        return passed("ch2-linker", "_start is at 80000000 whatever the file order, and .bss is zeroed even when it's empty.")


def age_tree(work):
    """Give every source an old time and every build product a slightly newer one, as after a build."""
    now = time.time()
    for name in os.listdir(work):
        old = now - (90 if name.endswith((".o", ".elf")) else 100)
        os.utime(os.path.join(work, name), (old, old))


def compiled(text):
    """The source files a make run compiled, in order."""
    return re.findall(r" -c .*?(\S+\.[cS])\s*$", text, re.M)


def check_ch2_make(src):
    with tempfile.TemporaryDirectory(prefix="cinder-ch2-") as work:
        copy_tree(src, work)
        build_make(work)
        if not check_layout("ch2-make", work) or not starts_once("ch2-make", run_with_junk(work)):
            return False
        age_tree(work)
        now = time.time() - 10
        os.utime(os.path.join(work, "kmain.c"), (now, now))
        _, text = make_quietly(work)
        dim("then changed the time on kmain.c and ran make again")
        if compiled(text) != ["kmain.c"] or "-o kernel.elf" not in text:
            bad("✗ FAIL ch2-make: after a change to kmain.c, make should compile kmain.c and link, and nothing else.")
            print("make printed:\n" + (text.rstrip() or "(nothing)"))
            print("Hint: kernel.elf should depend on the .o files, and each .o on its own source, through the two % rules.")
            return False
        _, text = make_quietly(work)
        if compiled(text) or "-o kernel.elf" in text:
            bad("✗ FAIL ch2-make: with nothing changed, make built something again.")
            print("make printed:\n" + text.rstrip())
            return False
        for target in ("run", "clean"):
            proc = subprocess.run(["make", "-n", target], cwd=work, capture_output=True, text=True)
            if proc.returncode != 0:
                bad(f"✗ FAIL ch2-make: the Makefile has no {target} target.")
                return False
        return passed("ch2-make", "make built the kernel, and then rebuilt only what had changed.")


def self_jumps(work, function):
    """Addresses in a function's disassembly where an instruction jumps to itself."""
    out = subprocess.run([OBJDUMP, "-d", "--no-show-raw-insn", f"--disassemble-symbols={function}", "kernel.elf"],
                         cwd=work, capture_output=True, text=True).stdout
    return [a for a, t in re.findall(r"^([0-9a-f]+):\s+j\s+0x([0-9a-f]+)", out, re.M) if int(a, 16) == int(t, 16)]


def check_ch2_uart(src):
    with tempfile.TemporaryDirectory(prefix="cinder-ch2-") as work:
        copy_tree(src, work)
        for name in ("uart.h", "uart.c"):
            if not os.path.exists(os.path.join(work, name)):
                bad(f"✗ There is no {name} in your folder.")
                print("Lesson 2.5 writes it.")
                sys.exit(1)
        build_make(work)
        out, _ = run_qemu(work, smp=2, timeout=2.0, expect_len=len(BANNER))
        dim("ran: qemu-system-riscv32 -machine virt -bios none -smp 2 ... -kernel kernel.elf")
        if out != BANNER:
            hint = None
            if not out:
                hint = "Nothing came out. Does uart_putc store the byte at offset 0 of 0x10000000?"
            elif out.count(BANNER) > 1:
                hint = "The banner came out twice: only hart 0 may run kmain."
            return compare("ch2-uart", BANNER, out, True, hint)
        spins = self_jumps(work, "uart_putc")
        if spins:
            bad("✗ FAIL ch2-uart: the banner is right, but uart_putc has an instruction that jumps to itself, at " + spins[0] + ".")
            print("clang read LSR once and would wait on that one value for ever. On QEMU THRE is always set, so it")
            print("works here. On a real 16550 it would hang. Hint: the uart pointer must point to volatile bytes.")
            return False
        age_tree(work)
        now = time.time() - 10
        os.utime(os.path.join(work, "uart.h"), (now, now))
        _, text = make_quietly(work)
        dim("then changed the time on uart.h and ran make again")
        if not {"kmain.c", "uart.c"} <= set(compiled(text)):
            bad("✗ FAIL ch2-uart: after a change to uart.h, make didn't compile the files that include it.")
            print("make printed:\n" + (text.rstrip() or "(nothing)"))
            print("Hint: add $(HEADERS) to the prerequisites of the %.o: %.c rule.")
            return False
        return passed("ch2-uart", "the banner came out through your driver, its wait loop reads LSR every time, and make knows about uart.h.")


def check_ch2(src):
    with tempfile.TemporaryDirectory(prefix="cinder-ch2-") as work:
        copy_tree(src, work)
        build_make(work)
        out, _ = run_qemu(work, stdin_bytes=CH2_INPUT, smp=2, expect_len=len(CH2_EXPECTED))
        dim("ran: qemu-system-riscv32 -machine virt -bios none -smp 2 ... -kernel kernel.elf")
        dim("sent to the UART: " + visible(CH2_INPUT))
        hint = None
        if out.count(b"CinderOS booted") > 1:
            hint = ("The banner appeared more than once. The check boots with -smp 2 (two harts): "
                    "boot.S must send every hart except hart 0 to the park loop.")
        elif not out:
            hint = ("Nothing came out. Check that boot.S is placed first (section .text.boot, "
                    "listed first in kernel.ld), that sp is set before `call kmain`, "
                    "and that uart_putc writes to 0x10000000.")
        elif out.startswith(CH2_EXPECTED.split(b"\r\n")[0]) and len(out) <= len(b"CinderOS booted. Type and I will echo.\r\n"):
            hint = ("The banner is right but nothing was echoed. Does uart_getc check LSR bit 0 (Data Ready) "
                    "at offset 5, and read the byte from offset 0?")
        elif b"\r\r" in out or b"hi there\rs" in out:
            hint = "Enter arrives as '\\r'. Echo it as \"\\r\\n\" (send '\\n' through uart_putc, which adds the '\\r')."
        return compare("ch2", CH2_EXPECTED, out, True, hint)


def check_with_test(check, src, test, expected, hints, headers, both=False):
    """Chapter 3: build the learner's kernel with a test kmain.c from this file, boot it, compare.

    both: build it twice, first with -O0 and then with the Makefile's -O2. Code with undefined
    behaviour (negating INT_MIN) can print the right thing at one level and not the other."""
    with tempfile.TemporaryDirectory(prefix="cinder-ch3-") as work:
        copy_tree(src, work)
        for name in headers:
            if not os.path.exists(os.path.join(work, name)):
                bad(f"✗ {name} is missing from your folder.")
                print(f"The lesson for check.py {check} writes it.")
                sys.exit(1)
        with open(os.path.join(work, "kmain.c"), "w") as f:
            f.write(test)
        dim(f"replaced kmain.c with the test kmain (see: python3 check.py {check} --show-test)")
        levels = [None]
        if both:
            with open(os.path.join(work, "Makefile"), encoding="utf-8") as f:
                makefile = f.read()
            if re.search(r"(?<!\S)-O2(?!\S)", makefile):
                levels = ["-O0", None]
        for level in levels:
            if len(levels) == 2:
                with open(os.path.join(work, "Makefile"), "w", encoding="utf-8") as f:
                    f.write(re.sub(r"(?<!\S)-O2(?!\S)", level, makefile) if level else makefile)
                subprocess.run(["make", "clean"], cwd=work, capture_output=True)
            build_make(work)
            if level:
                dim(f"(built with {level} in place of -O2: no optimisation)")
            out, exited = run_qemu(work, smp=1, timeout=5, expect_len=len(expected) + 1000)
            dim("ran: qemu-system-riscv32 -machine virt -bios none ... -kernel kernel.elf")
            if out != expected:
                result = compare(check, expected, out, exited, hint_from(hints, expected, out))
                if level:
                    print(f"(That was the build with {level}. The check builds with -O2 next, once this one passes.)")
                return result
            if not exited:
                dim("(QEMU did not power off by itself, but the output is complete.)")
        return compare(check, expected, out, exited)


TESTS = {
    "ch3-nolibc": (CH3N_TEST_KMAIN, CH3N_EXPECTED, CH3N_HINTS, ("kstring.h", "uart.h")),
    "ch3-strings": (CH3S_TEST_KMAIN, CH3S_EXPECTED, CH3S_HINTS, ("kstring.h", "uart.h")),
    "ch3-varargs": (CH3V_TEST_KMAIN, CH3V_EXPECTED, CH3V_HINTS, ("kprintf.h",)),
    "ch3-numbers": (CH3D_TEST_KMAIN, CH3D_EXPECTED, CH3D_HINTS, ("kprintf.h",), True),
    "ch3": (CH3_TEST_KMAIN, CH3_EXPECTED, CH3_HINTS, ("kprintf.h", "kstring.h", "uart.h"), True),
}


def test_check(check):
    return lambda src: check_with_test(check, src, *TESTS[check])


CHECKS = {"ch0": check_ch0, "ch0-reset": check_ch0_reset, "ch1-calls": check_ch1_calls,
          "ch1-stack": check_ch1_stack, "ch1-convention": check_ch1_convention, "ch1-cc": check_ch1_cc,
          "ch2-boot": check_ch2_boot, "ch2-sections": check_ch2_sections, "ch2-linker": check_ch2_linker,
          "ch2-make": check_ch2_make, "ch2-uart": check_ch2_uart, "ch2": check_ch2,
          **{name: test_check(name) for name in TESTS}}


def main():
    ap = argparse.ArgumentParser(description="Build, boot and check your CinderOS kernel.")
    ap.add_argument("chapter", choices=sorted(CHECKS) + ["ch1"], help="which chapter's check to run")
    ap.add_argument("--dir", default="os", help="the kernel folder to check (default: os)")
    ap.add_argument("--show-test", action="store_true", help="Chapter 3 checks: print the test kmain.c and exit")
    args = ap.parse_args()

    if args.chapter == "ch1":
        print("Each lesson of Chapter 1 has its own check: ch1-calls, ch1-stack, ch1-convention, ch1-cc.")
        return 1
    if args.show_test:
        if args.chapter not in TESTS:
            print("Only the Chapter 3 checks use a test kmain: " + ", ".join(TESTS) + ".")
            return 1
        print(TESTS[args.chapter][0])
        return 0

    src = args.dir if os.path.isabs(args.dir) else os.path.join(os.getcwd(), args.dir)
    if not os.path.isdir(src):
        alt = os.path.join(ROOT, args.dir)
        if os.path.isdir(alt):
            src = alt
        else:
            bad(f"✗ No folder called {args.dir}.")
            return 1
    check_tools()
    print(f"Checking {args.chapter} in {os.path.relpath(src)}")
    passed = CHECKS[args.chapter](src)
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
