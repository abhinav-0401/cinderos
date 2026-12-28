# CinderOS on the Windows machine (read this first, Claude)

## What this is, and why
CinderOS is a course the learner (the owner of this repo) is working through: they write a small
RISC-V (RV32) operating system from the CPU's reset vector up, in freestanding C and assembly,
under QEMU. The course is plain HTML pages, with `check.py` checking each lesson's code. It was
written on their Mac. They're continuing it on a Windows 11 x64 work machine, inside WSL2 (Ubuntu 24.04),
during a quiet week at work.

`CLAUDE.md` holds the full rules: who the learner is, the Crafting Interpreters method (one
growing program, top down, the problem before the fix), and the lesson size. The most important rule is at its end,
**"Plain words"**: short sentences, one idea each, ordinary words, no clever writing. The learner
reads after long workdays and wants every line clear on the first read.

## Rules for you
- `os/` is the learner's folder. Never write code there unless they ask. When they're stuck, give the
  smallest useful hint first, then more if they ask.
- Status: lessons −1.1 to 3.5 are written. 2.1 to 3.5 were just rebuilt and the learner hasn't read
  them yet. They're short (600 to 1,000 words); ask how they feel before changing them. Chapters 4 to
  17 aren't written: don't start them until the learner asks.
- For a big build (new lessons), hand it to a background agent (Sonnet, or Opus at medium or high
  effort, never xhigh). Give it a complete brief and check its work before you report.
- The pages' outputs were captured with clang 21.1.5 and QEMU 10.2.2 on macOS. If a run here
  differs (addresses, QEMU messages), tell the learner, and add a short note rather than silently
  rewriting the page.
- Unchecked on the Mac: that Backspace sends 0x7f, and the `abclo` screen in lesson 2.6. Check
  both here if you can.

## Setting up WSL (Ubuntu 24.04)
Clone the repo into the Linux home folder (`~/`), not under `/mnt/c`, which is slow. Then:

    sudo apt update
    sudo apt install -y make python3 git device-tree-compiler qemu-system-misc nodejs
    wget https://apt.llvm.org/llvm.sh && chmod +x llvm.sh && sudo ./llvm.sh 21 && rm llvm.sh
    sudo apt install -y llvm-21 lld-21
    echo 'export LLVM=/usr/lib/llvm-21/bin' >> ~/.bashrc && source ~/.bashrc

- clang 21 comes from apt.llvm.org so that the code matches the course. Ubuntu's own clang 18 also targets
  RISC-V, but its output can differ.
- `qemu-system-misc` provides `qemu-system-riscv32` (version 8.2 on 24.04, older than the Mac's 10.2).
- Wherever a lesson says `brew install` or `~/.zshrc`, use the commands above and `~/.bashrc` instead.
  `check.py` finds clang through `$LLVM`, or in `/usr/lib/llvm-21/bin`.
- To read the course, run `python3 -m http.server 8000` in this folder and open <http://localhost:8000/> in
  the Windows browser (WSL2 forwards localhost). Progress is saved in that browser, separately from the Mac.
- To quit QEMU, press Ctrl-A, then X.

## First thing to do here
Check that everything works on Linux, then tell the learner the result:

    $LLVM/clang --version; qemu-system-riscv32 --version
    python3 tools/verify.py      # must end with "all good"
    node tools/test_rvsim.mjs

If something fails because of Linux or the older QEMU, fix the tools (keep them working on the Mac too)
and say what you changed.

## Keeping the Mac and Windows in sync
This repo is how the two machines share work, including the learner's `os/` code. Commit and push at
the end of a session, and pull at the start of the next.
