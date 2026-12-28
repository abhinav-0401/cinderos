# CinderOS: rules for writing this course

> On the Windows/WSL machine, read `WINDOWS.md` first.

CinderOS is an interactive web tutorial in which the learner builds a small operating system
from the CPU's reset vector upwards: 32-bit RISC-V, freestanding C, under QEMU's `virt`
machine on an M4 MacBook Air. Same family of course as `~/Projects/Learn/GoTut` and
`~/Projects/Learn/LLMTut` (plain HTML/CSS/JS, no build step, progress in localStorage,
a "shelf" of reference pages, a callout for every tool). Read those two for structure.

## The learner

- Writes C (a kilo editor rewrite, clox), several interpreters (Go, C++), a 6502 emulator,
  CHIP-8 emulators. So: knows fetch-decode-execute, registers and opcodes as an emulator
  author, but **from the outside**. Has written almost no assembly ("added two registers,
  years ago") and does not know how a stack works in assembly or *why* it works that way.
- Knows pointers and pointer arithmetic, structs. Has forgotten `volatile`, alignment and
  padding. Does not know `.bss`. Believes `.data` holds compile-time constants (it holds
  initialised writable globals; constants go in `.rodata`): correct this kindly, with a
  real `llvm-readelf`/`llvm-objdump` run that shows where each kind of variable lands.
- Started "OS in 1000 lines" twice (`~/Projects/Learn/GrandOS`, `MilleOS`) and stalled.
  Complaints about it: instructions used without explanation, printf not explained, a
  tarball used as a filesystem. **Hates shortcuts and cryptic one-liners.**
- Inspirations: *OS in 1000 lines* (scope and order), *The Odin Project* (read, then build
  it yourself), *A Tour of Go* (small interactive steps you run in the browser).

## Destination

Something on the scale of MS-DOS 3/4 or early UNIX: a kernel that boots from reset,
handles traps and timer interrupts, manages memory with paging, runs user programs in
user mode with system calls, schedules processes, drives a virtio disk, stores files in a
**real filesystem the learner designs and writes** (plus a host-side `mkfs` tool, also
written by the learner; never a tarball), and gives a shell. `roadmap.html` lists the whole
path; chapters not yet written are shown greyed out.

## Platform facts (verified on this Mac, 2026-12-12)

- Homebrew LLVM clang 21.1.5 at `/opt/homebrew/opt/llvm/bin/clang`;
  `ld.lld` at `/opt/homebrew/bin/ld.lld`; `llvm-objdump`, `llvm-readelf`, `llvm-objcopy`
  in `/opt/homebrew/opt/llvm/bin`. Apple's `/usr/bin/clang` is NOT the one to use.
- QEMU 10.2.2: `qemu-system-riscv32`. Python 3.14, Node 22 available.
- Flags: `--target=riscv32-unknown-elf -march=rv32ima_zicsr -mabi=ilp32 -ffreestanding
  -nostdlib -fuse-ld=lld`. Run: `qemu-system-riscv32 -machine virt -bios none -nographic
  -serial mon:stdio -kernel kernel.elf`.
- With `-bios none` the hart starts at `0x1000` (QEMU's reset ROM): `auipc t0,0`,
  `addi a2,t0,40`, `csrrs a0,mhartid,zero`, `lw a1,32(t0)`, `lw t0,24(t0)`, `jr t0`,
  which lands at `0x80000000`, the start of RAM, in **machine mode**. There is no OpenSBI
  and no firmware: the learner writes everything after that jump. (`-d in_asm -D file`
  shows the trace.)
- UART: NS16550A at `0x10000000`.

## Lesson size (the learner's request, 2026-12-19)

The first version had eight lessons of 60 to 120 minutes. The learner liked the depth but the
length killed the desire to start. These rules win over anything below that conflicts.

- **30 to 40 minutes per lesson, task included.** Roughly 15 minutes of reading and 15 to 20
  of doing. Budget: 1,100 to 1,600 words of visible prose (text inside closed folds and code
  blocks doesn't count). Over budget means split the lesson, not shrink the type.
  `python3 tools/budget.py` measures it.
- **One new idea per lesson**, and it ends with something that works.
- **Hands on the keyboard within the first 5 minutes or so.** Run it first, explain outwards
  from what just happened. Never put a reference section in front of the first run.
- **Two tiers of explanation.**
  - *The ideas* (why a stack, why it grows down, why this address, why volatile) keep full
    depth: the problem, what engineers came up with, what it cost. Don't thin these out.
  - *The equipment* (flags, tools, file formats, directives, version quirks) gets one or two
    plain lines, at the moment it matters, inside the sentence that needs it. The rest lives
    on the shelf, one link away.
- **Weave, don't front-load.** If a build command has seven flags, explain the two this lesson
  is about. Each other flag gets its line when its effect can be seen, or a link to the toolbox.
- **Say a thing once.** No "(Above.)" tables. Later lessons link back instead of repeating.
- "What breaks without it" is for ideas and for mistakes the learner will really make, not for
  every flag. "The run differs from the books" notes go in a closed fold unless the learner
  would otherwise get stuck.
- Chapters keep their numbers; they grow more lessons instead. Cutting text from a lesson
  means moving it to the shelf if it's worth keeping, never silently losing a fact.

## What assembly to explain (the learner's request, 2026-12-19)

The learner is doing a basic RISC-V assembly tutorial elsewhere. Don't teach the basics here.

- **Assume known:** registers and ABI names, arithmetic and logic, immediates, `li`/`la`/`mv`,
  loads and stores, branches, jumps, loops. Use them freely: no walk-through, no table of
  what each does. A short comment in the code saying *why* a line is there is welcome, and
  the mnemonic may link to `shelf/isa.html`.
- **Still explain properly:** functions (`call`/`ret`, `ra`, the stack, prologues, the calling
  convention); CSRs and their instructions (`csrr`, `csrw`, `csrrs`, ...) and what each CSR and
  each bit in it means (`mstatus`, `mie`, `mcause`, ...); traps, `ecall`, `mret`, `wfi`;
  privilege modes; `sfence.vma`, `fence`, atomics; and anything odd or kernel-only.
- Chapter 0 must work before that tutorial is done: its few basic instructions get a
  few words each. Lesson 1.1 says in an aside what it assumes, with a link to Chapter −1.
- `shelf/assembly.html` (id `shelf-asm`) is the optional refresher: the old registers lesson with its
  steppers, plus exercises from the old stack and compiler pages (sumsq, fib, a ninth argument, a loop
  that calls). Optional pages don't count towards progress.

## Lesson plan for Chapters 0 to 3

Ids in use (`ch0*`, `ch1-*`, `ch2`, `ch2-uart`, `ch3`, `ch3-printf`) keep working. The old id `ch1` is
retired: its page is `shelf-asm`. Lesson 3.1 has the id `ch3` but its solution folder is `solutions/ch3-nolibc`,
and lesson 3.5 (`ch3-printf`) uses `solutions/ch3`, the end of the chapter: `FOLDERS` in `tools/weave.py`.

| Lesson | Id | The one idea | What the kernel gains |
|---|---|---|---|
| 0.1 Make the machine speak | `ch0` | a store to the right address prints a letter | `boot.S`: X, then a hang loop |
| 0.2 Where everything lives | `ch0-map` | one address space holds RAM, ROM and devices | nothing (a temporary off switch) |
| 0.3 Six instructions before yours | `ch0-reset` | how control reaches 0x80000000 | harts other than 0 go to hang |
| 1.1 Calls, and the problem of ra | `ch1-calls` | one return address register isn't enough | `early.S`: `puts`, `putc`; `ra` in `t3` for now |
| 1.2 The stack | `ch1-stack` | calls nest, so storage can be last in, first out | `sp`, frames, `\r` before `\n` by recursion |
| 1.3 Who saves what | `ch1-convention` | the caller-saved/callee-saved bargain | `puthex`; `s` registers in `puts` and `_start` |
| 1.4 C is this | `ch1-cc` | C follows the rules you just learned | `report.c`: `report(name, value)` |
| 2.1 From reset to C | `ch2-boot` | what C needs before `kmain` can run | booting into C |
| 2.2 Where variables live | `ch2-sections` | .text, .rodata, .data, .bss | predicting sections, zeroing .bss |
| 2.3 The linker script | `ch2-linker` | you decide the memory layout | your own `kernel.ld` |
| 2.4 A Makefile | `ch2-make` | rebuild only what changed | `make run` |
| 2.5 The UART and volatile | `ch2-uart` | memory that isn't memory | a banner from a real driver |
| 2.6 Talking back | `ch2` | input by polling | echo, `check.py ch2` |
| 3.1 No libc | `ch3` | clang calls functions you never wrote | memset, memcpy |
| 3.2 The other string functions | `ch3-strings` | overlap, and why memmove exists | `check.py ch3-strings` |
| 3.3 Any number of arguments | `ch3-varargs` | how `...` works in registers | kprintf's loop: `%c %s %%` |
| 3.4 Numbers to text | `ch3-numbers` | digits come out backwards; INT_MIN | `%d %u %x` |
| 3.5 kprintf | `ch3-printf` | widths and padding | `check.py ch3` |

Chapter −1 (`ch-1/`, ids `pre-asm` and `pre-calls`, optional, asked for by the learner 2026-12-19) condenses mcyoung's "Understanding
Assembly, Part I" in our own words, with credit. It grows one loop, zeroing memory, in the page's stepper; Chapter 2
uses the same loop for `.bss`, and lesson 2.2 says so. The learner asked for calls and the stack here too, so `pre-calls`
introduces them in the stepper, and Chapter 1 meets the same ideas again in the kernel.

Status (2026-12-23): Chapters −1 to 3 are written in the Crafting Interpreters manner, with the plain-words
voice. Chapter 2 starts from `solutions/ch1-cc`, replaces `boot.S`, and keeps `early.S` and `report.c`; every
solution from `ch2-boot` on contains them. Each lesson from 2.1 to 3.5 has its own check (`check.py ch2-boot`,
`ch2-sections`, `ch2-linker`, `ch2-make`, `ch2-uart`, `ch2`, `ch3-nolibc`, `ch3-strings`, `ch3-varargs`,
`ch3-numbers`, `ch3`). `ch3-numbers` and `ch3` build at `-O0` first, then `-O2`, because the naive INT_MIN
code only goes wrong at `-O0` with clang 21. Chapter 4 is where `report` earns its keep.

## Teaching rules

- No "magic". If something cannot be fully explained yet, say exactly which later lesson
  explains it and give the one-paragraph version now.
- Every RISC-V instruction (and pseudo-instruction, with its expansion) used anywhere has an
  entry on `shelf/isa.html`. Link to it at first use; explain in the lesson only the kinds
  listed under "What assembly to explain".
- Every tool, flag and file format has a full entry on `shelf/toolbox.html` with an `id`. In the
  lesson it gets one or two lines and a link to that entry, not a callout of its own.
- Facts, addresses, disassembly, sizes and outputs in the prose come from real runs on this
  Mac, not from memory. If a run contradicts a book or spec, trust the run and say why.
- Never write code in `os/`: that is the learner's kernel. Reference solutions live in
  `solutions/<lesson-id>/` as complete trees that build and pass `check.py`.
- Lesson ids are stable keys (progress and `solutions/` depend on them). Register lessons in
  `LESSONS` in `assets/tutorial.js`.
- After touching any check or solution, run `python3 tools/verify.py`; it must say
  "all good".
- Assume intelligence, not knowledge. Never condescend.

## How chapters are written: the Crafting Interpreters method (the learner's request, 2026-12-19)

The learner's favourite book is Robert Nystrom's *Crafting Interpreters*: "the style is perfect. I have
never seen a better book for me." They asked for this course to be "exactly like that". Learn the method
from it; never copy its text, jokes or drawings. **This section wins over every other rule in this file**,
except the 30 to 40 minute limit, which the learner also set (90-minute lessons "break the desire to do it").

### One program, and it grows
- The learner types every line of one real program, in the text, as it's explained. The text *is* the
  program. No practice programs in another domain, no scratch projects, nothing that is thrown away.
- It runs at the end of every section, even if it does little.
- To look inside something, use a ready-made command and its real output, never a program written for that.

### Code is built top down
1. Say in plain words what we're about to make and how it will work.
2. Write the outermost function first. It may call things that don't exist yet; say so, and go there next.
3. Write each helper at the moment the code needs it, and say why it's worth having.
4. Snippets are short (about 3 to 15 lines), each labelled with its file and where it goes ("in main()",
   "add after routes()", "replace 2 lines"), with a dimmed line or two of surrounding code when it goes
   inside something. **Every line of the program appears in the text**, and applying the snippets in
   order gives exactly the solution files. `tools/weave.py` proves it.
5. Prose sits beside each snippet: before it, why; after it, what isn't obvious. Never a whole listing
   followed by an explanation, a list or a table of what its lines do.
6. Do the simple thing first, run it, meet the real problem, then fix it. The reader sees the failure
   before hearing the cure.

### Shape
A chapter is a piece of writing, not a form. No "Mental model / Type and run / Milestone" labels; sections
have titles of their own. It opens with why this chapter exists and what we'll have at the end. It ends with:
- **Challenges**: two or three, optional, done alone, worth doing. Answers in folds.
- **Design note** (when there's a real one): a short opinionated essay on a trade-off met in the chapter,
  up to 300 words, outside the word budget.

### Asides and drawings
- Asides sit in the margin, level with the line they belong to (inline on narrow screens): history, a
  caveat, a joke, a "you may wonder". Three to six a chapter, one to three sentences each.
- One or two drawings a chapter, in the manner of a pen sketch with hand-lettered labels, as inline SVG in
  the course's own colours. A drawing shows something prose is bad at. Interactive models stay only where
  stepping through really helps.

### Voice
One person who loves this, explaining it to a smart friend: "we", full paragraphs that lead into each
other, opinions, honesty about what's ugly, dry humour when it comes naturally. Warm and literary, but
every technical claim is literal and exact. No clipped strings of facts, no extended or cute metaphors
standing in for an explanation, no hype. British spelling. No invented quotations or anecdotes.

### Length
30 to 40 minutes including typing, 1,100 to 1,600 words of visible prose. Too long means split the
chapter. Ideas get full depth; flags and tools get a line where they matter.

### How it's built here
- `<main class="lesson book">`. Components: woven snippets (`data-weave`, `-title="os/..."`, `-note`, `-dim`,
  `-cut`, `-gap`; see the top of `tools/weave.py`), `<aside class="side">`, `<figure class="sketch">`,
  `<ol class="challenges">`, `<section class="design-note">`, and a `.task` with the check and the whole
  files in a fold. Woven snippets keep their indentation, so start them at column 0.
- Lessons continue from one another, so `weave.py` carries the files along. Add a new lesson to `LESSONS` there
  and to `RECUT` in `tools/budget.py`. `python3 tools/weave.py <lesson-id> <n> DIR` writes the kernel as it is
  after snippet n: build that, boot it, and paste what it really prints.
- The broken versions in the text are real. The failures in 1.1 (the kernel reads out the device tree), 1.2
  (blank lines for ever, then silence because `sp` is 0) and 1.3 (`8111...`) were all captured from QEMU.
  If you change `puts`, `putc` or `puthex`, run them again: the failures depend on which registers are used.
- The stepper takes `data-uart` for code that talks to the serial port: it prints bytes stored at 0x10000000,
  says "ready" at offset 5, and stops at a jump to itself.

## Plain words (the learner's rule, 2026-12-23; it overrides anything above about voice)
The learner reads after 10-hour workdays, with the IDE open. Every sentence must make sense on the first
read, next to the code. Reaction to aim for: "oh yeah, of course". The old voice was "trying to be way too
smart without any substance": they re-read lines three times. Keep the method (one growing program, problem
before cure, real outputs); drop the cleverness.
- Say what the code does, plainly, then why, in one or two short sentences. Point at the exact line or name.
- One idea per sentence. Short sentences. Ordinary words.
- Concrete beats abstract: show the actual input, output or line, not a hypothetical chain of events.
- No personification ("the compiler sulks"), no jokes or asides that need decoding, no rhetorical set-ups,
  no meta-talk ("we've made the decisions that matter"), no clever headings. Headings say what's in the section.
- Test every paragraph: would someone tired understand it without reading it twice?
