/* CinderOS: shared page behaviour. Lesson registry, progress (localStorage), navigation,
   syntax highlighting (C, RISC-V assembly, disassembly, linker scripts, Makefiles, shell,
   QEMU output), links from every instruction to the ISA shelf page, quizzes, task ticks,
   and the hook into the rvsim stepper's `rvsim:pass` event.
   Plain JS, no dependencies, works from http:// and file://.
   Structure follows LLMTut's assets/tutorial.js. */
(function () {
  'use strict';

  /* ---------------- the course ---------------- */
  // Lesson ids are stable keys: saved progress and solutions/<chapter>/ depend on them.
  const LESSONS = [
    { id: 'pre-asm', ch: -1, n: 1, title: 'The language underneath', href: 'ch-1/index.html',
      blurb: 'Optional. Enough RISC-V assembly to start: translate one C loop by hand in a machine inside the page, wipe too much memory, then stop in time. Skip it if sw zero, 0(t0) already makes sense.' },
    { id: 'pre-calls', ch: -1, n: 2, title: 'There and back', href: 'ch-1/calls.html',
      blurb: 'Optional. Functions and the stack: turn the loop into a function, call it from another, watch that one lose its way home, and finish with the same twelve instructions clang writes.' },
    { id: 'ch0', ch: 0, n: 1, title: 'Make the machine speak', href: 'ch0/index.html',
      blurb: 'Type the first lines of your kernel and watch a bare machine print a letter. Then why storing a byte can do that, and where a CPU goes when its program runs out.' },
    { id: 'ch0-map', ch: 0, n: 2, title: 'Where everything lives', href: 'ch0/map.html',
      blurb: 'One set of addresses holds RAM, ROM and every device. Read the map from the running machine, find your own kernel in it, and use a single store to switch the power off.' },
    { id: 'ch0-reset', ch: 0, n: 3, title: 'Six instructions before yours', href: 'ch0/reset.html',
      blurb: 'What runs between power-on and your first instruction, what it leaves in the registers, and why two CPUs print two letters. The kernel learns to run on one.' },
    { id: 'ch1-calls', ch: 1, n: 1, title: 'Calls, and the problem of ra', href: 'ch1/index.html',
      blurb: 'A whole message, through puts and putc. Then one of them forgets where it came from, and the machine starts reading its own memory aloud.' },
    { id: 'ch1-stack', ch: 1, n: 2, title: 'The stack', href: 'ch1/stack.html',
      blurb: 'putc has to call itself, and every simple place to keep a return address fails. What works, why it grows downwards, and what sp is really for.' },
    { id: 'ch1-convention', ch: 1, n: 3, title: 'Who saves what', href: 'ch1/convention.html',
      blurb: 'A hex printer that prints 8 and then 1 for ever, and the bargain between callers and callees that puts it right.' },
    { id: 'ch1-cc', ch: 1, n: 4, title: 'C is this', href: 'ch1/compiler.html',
      blurb: 'The kernel\'s first C function. Read what clang makes of it, and find the same prologue you wrote by hand.' },
    { id: 'ch2-boot', ch: 2, n: 1, title: 'From reset to C', href: 'ch2/boot.html',
      blurb: 'A new boot.S that gives C a stack and calls kmain. The other harts sleep with wfi, and ps shows the difference it makes.' },
    { id: 'ch2-sections', ch: 2, n: 2, title: 'Where variables live', href: 'ch2/sections.html',
      blurb: 'A counter that keeps counting across resets. .text, .rodata, .data and .bss, read with llvm-readelf, and a loop in boot.S that zeroes .bss.' },
    { id: 'ch2-linker', ch: 2, n: 3, title: 'The linker script', href: 'ch2/linker.html',
      blurb: 'List the files in another order and the kernel crashes. kernel.ld fixes where every section goes, marks the edges of .bss and sets aside 16 KiB for the stack.' },
    { id: 'ch2-make', ch: 2, n: 4, title: 'A Makefile', href: 'ch2/make.html',
      blurb: 'The build command becomes a Makefile written from nothing: rules, variables, pattern rules, and make run. Touch one file and only that file is compiled again.' },
    { id: 'ch2-uart', ch: 2, n: 5, title: 'The UART and volatile', href: 'ch2/uart.html',
      blurb: 'A UART driver in C. Its wait loop compiles to a jump to itself until the pointer is volatile, and make learns about headers.' },
    { id: 'ch2', ch: 2, n: 6, title: 'Talking back', href: 'ch2/echo.html',
      blurb: 'uart_getc and an echo loop. The Return key sends \\r, so the kernel turns it into a new line. Task: check.py ch2.' },
    { id: 'ch3', ch: 3, n: 1, title: 'No libc', href: 'ch3/nolibc.html',
      blurb: 'There is no stdio.h. A struct copy makes clang call memcpy by itself, so the kernel writes memset and memcpy.' },
    { id: 'ch3-strings', ch: 3, n: 2, title: 'The other string functions', href: 'ch3/strings.html',
      blurb: 'memmove, memcmp and strlen. A memmove that copies forwards turns abcdefgh into abababab, and copying backwards fixes it.' },
    { id: 'ch3-varargs', ch: 3, n: 3, title: 'Any number of arguments', href: 'ch3/varargs.html',
      blurb: 'kprintf\'s main loop with %c, %s and %%. Why a char arrives as an int, and how the prologue turns a1 to a7 into an array that va_arg walks.' },
    { id: 'ch3-numbers', ch: 3, n: 4, title: 'Numbers to text', href: 'ch3/numbers.html',
      blurb: '%d, %u and %x. Digits come out backwards, and INT_MIN prints punctuation until the negation is done in unsigned arithmetic.' },
    { id: 'ch3-printf', ch: 3, n: 5, title: 'kprintf', href: 'ch3/printf.html',
      blurb: 'Widths, padding with spaces or zeros, and %p. Then the kernel prints its own layout. Task: check.py ch3.' },

    { id: 'shelf-tools', ch: 'shelf', n: 0, title: 'The toolbox', href: 'shelf/toolbox.html',
      blurb: 'Every tool and every flag the course uses: clang, lld, llvm-objdump, llvm-readelf, QEMU, make, dtc, check.py.' },
    { id: 'shelf-isa', ch: 'shelf', n: 1, title: 'RISC-V instructions', href: 'shelf/isa.html',
      blurb: 'Every instruction and pseudo-instruction used so far: format, encoding, what it does, an example, and the expansion of each pseudo.' },
    { id: 'shelf-numbers', ch: 'shelf', n: 2, title: 'Numbers in binary', href: 'shelf/numbers.html',
      blurb: 'Binary and hex, two\'s complement, sign extension, masks and shifts, endianness.' },
    { id: 'shelf-cmem', ch: 'shelf', n: 3, title: 'C and memory', href: 'shelf/c-memory.html',
      blurb: 'Pointers to fixed addresses, volatile, alignment and padding measured on riscv32, integer promotions, storage durations and sections.' },
    { id: 'shelf-elf', ch: 'shelf', n: 4, title: 'ELF files', href: 'shelf/elf.html',
      blurb: 'What is inside kernel.elf: headers, sections, segments, symbols, and how to read llvm-readelf.' },
    { id: 'shelf-asm', ch: 'shelf', n: 5, title: 'Assembly, from the beginning', href: 'shelf/assembly.html',
      blurb: 'Optional. Registers, encodings, immediates, loads, stores, branches and calls in a stepper, with extra exercises: array sums, strlen, recursive fib, a ninth argument.' },
  ];

  // The whole path. Chapters 0-3 are live; the rest are planned and shown greyed out.
  const CHAPTERS = [
    { ch: -1, title: 'Before the beginning', live: true,
      text: 'RISC-V assembly for someone who has written emulators but not much assembly: registers, immediates, loads and stores, branches, calls and the stack.',
      builds: 'a loop that fills memory with zeros, which your kernel needs in Chapter 2, first as a loop and then as a function that calls another.' },
    { ch: 0, title: 'The machine you\'re about to own', live: true,
      text: 'Print a letter with no operating system underneath, read the memory map from the running machine, and trace the six instructions in the reset ROM that hand control to you.',
      builds: 'The first lines of the kernel: one hart, one letter.' },
    { ch: 1, title: 'The early console', live: true,
      text: 'A console in assembly that works before C does. Calls, the stack and the calling convention each arrive when the code breaks without them, and the chapter ends with a C function reading like something you wrote by hand.',
      builds: 'puts, putc and puthex in assembly, which the kernel keeps for its worst moments, and its first function in C.' },
    { ch: 2, title: 'From reset to your first byte, in C', live: true,
      text: 'The kernel moves to C: a boot.S that sets up a stack, the sections a C program is made of, a linker script, a Makefile, and a UART driver whose wait loop needs volatile.',
      builds: 'A kernel that boots into C, prints a banner and echoes your typing.' },
    { ch: 3, title: 'printf from nothing', live: true,
      text: 'There is no C library, so the kernel writes what it needs: the memory functions clang calls by itself, then kprintf, with variadic arguments, numbers turned into digits, and widths.',
      builds: 'kprintf with widths and padding, and memset, memcpy, memmove, memcmp, strlen.' },
    { ch: 4, title: 'Traps: when the CPU stops and asks for help',
      text: 'What happens on an illegal instruction, a bad address or an ecall: mtvec, mcause, mepc and mtval. Save every register into a trap frame, print a panic screen with the cause and the faulting instruction, and return with mret. The first time your kernel survives its own mistakes.',
      builds: 'A trap handler in assembly and C, and a panic() that tells you what went wrong.' },
    { ch: 5, title: 'Time and the timer interrupt',
      text: 'The CLINT\'s mtime and mtimecmp registers (the ones at 0x2000000 in the memory map), interrupt enable bits in mstatus and mie, and the difference between an interrupt and an exception. Ticks, a sleep function, and why interrupts must be handled in a few microseconds.',
      builds: 'A kernel that counts ticks while doing other work.' },
    { ch: 6, title: 'Privilege: from machine mode to supervisor mode',
      text: 'Why one all-powerful mode is not enough. Machine, supervisor and user modes, mstatus.MPP and mret, delegating traps with medeleg and mideleg, and physical memory protection (PMP). The kernel moves into supervisor mode and machine mode shrinks to a thin layer you wrote, which is what OpenSBI is on real boards.',
      builds: 'The kernel running in S-mode, with a small M-mode layer for the timer.' },
    { ch: 7, title: 'Physical memory: a page allocator',
      text: 'Find out how much RAM there is (the device tree QEMU passes in a1 at reset), then hand it out in 4 KiB pages with a free list. Poisoning freed pages to catch use-after-free bugs.',
      builds: 'kalloc() and kfree() for physical pages.' },
    { ch: 8, title: 'Paging: virtual memory with Sv32',
      text: 'The problem virtual memory solves (isolation, and programs that all think they start at the same address). Sv32\'s two-level page tables, the satp register, the TLB and sfence.vma. Map the kernel, turn on the MMU, and survive the instruction right after.',
      builds: 'A kernel running with paging on, and a page-table walker you can print.' },
    { ch: 9, title: 'Processes and the context switch',
      text: 'What a process is to the kernel: a structure, a kernel stack, saved registers. Write the context switch in assembly (which registers must be saved, and why the calling convention means only the callee-saved ones) and switch between two kernel threads.',
      builds: 'Cooperative multitasking inside the kernel.' },
    { ch: 10, title: 'User mode and system calls',
      text: 'Drop into user mode with sret, give each program its own page table, and let it ask for services with ecall. A system call table, checking user pointers before trusting them, and the first program that runs outside the kernel.',
      builds: 'A user program that prints through write().' },
    { ch: 11, title: 'Scheduling and preemption',
      text: 'The timer interrupt takes the CPU back from a program that never yields. Round-robin scheduling, sleep and wakeup, and the race conditions that appear the moment an interrupt can arrive between any two instructions.',
      builds: 'Several user programs sharing the CPU.' },
    { ch: 12, title: 'Device interrupts: the PLIC and a real console',
      text: 'The PLIC at 0xc000000 routes interrupts from devices to harts. Turn the polling UART into an interrupt-driven one with an input buffer, so the CPU sleeps until you type.',
      builds: 'An interrupt-driven console with line editing.' },
    { ch: 13, title: 'A disk: the virtio block driver',
      text: 'The virtio-mmio slots at 0x10001000 from the memory map. Feature negotiation, virtqueues (descriptor table, available and used rings), and reading and writing 512-byte sectors of a disk image QEMU attaches.',
      builds: 'read_block() and write_block() on a real (emulated) disk.' },
    { ch: 14, title: 'Designing a filesystem, and mkfs',
      text: 'You design the on-disk format: superblock, free-block bitmap, inodes with direct and indirect blocks, directories as files of names. Then write mkfs, a host-side C program that builds a disk image from a folder on your Mac. No tarballs.',
      builds: 'Your filesystem format, documented, and a mkfs tool that writes it.' },
    { ch: 15, title: 'The filesystem in the kernel',
      text: 'A buffer cache, reading inodes, walking paths, and open, read, write and close through file descriptors. Crash consistency: what happens if the power goes in the middle of a write, and the simplest fix.',
      builds: 'cat and ls working on files your mkfs wrote.' },
    { ch: 16, title: 'Loading programs: exec and a tiny libc',
      text: 'Parse ELF files from your own filesystem, build an address space and jump into it. A user-space C runtime: crt0, system call stubs, and the printf you already wrote, now on the other side of the system call boundary. fork and wait.',
      builds: 'exec("/bin/hello") from the kernel, and fork/exec/wait for users.' },
    { ch: 17, title: 'The shell',
      text: 'A command line: read a line, split it into arguments, fork, exec, wait. Built-in commands, a handful of user programs (ls, cat, echo, mkdir, rm), and the moment your machine feels like a computer from 1985.',
      builds: 'A shell running on your kernel, on your filesystem.' },
  ];

  /* ---------------- storage (per-browser convenience only) ---------------- */
  const KEY = 'cinderos:v1';
  function loadState() {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; }
  }
  const state = loadState();
  state.q = state.q || {};          // quiz id -> { first, solved }
  state.task = state.task || {};    // task id -> true once the learner ticks "check.py passed"
  state.sim = state.sim || {};      // rvsim exercise id -> true once its data-check passed
  state.done = state.done || {};    // lesson id -> true
  state.totals = state.totals || {};// lesson id -> { tasks, sims, quizzes }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* storage unavailable */ }
  }

  /* ---------------- helpers ---------------- */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'html') n.innerHTML = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== false && attrs[k] != null) n.setAttribute(k, attrs[k]);
    }
    for (const k of kids) if (k != null) n.append(k.nodeType ? k : document.createTextNode(String(k)));
    return n;
  }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function slug(s) { return s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60); }
  function dedent(src) {
    let lines = src.replace(/\r\n?/g, '\n').split('\n');
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    let min = Infinity;
    for (const l of lines) if (l.trim()) min = Math.min(min, l.match(/^ */)[0].length);
    if (!isFinite(min)) min = 0;
    return lines.map(l => l.slice(min)).join('\n');
  }
  function rootPath() { return document.body.dataset.root || '.'; }

  /* ---------------- the ISA shelf: which instruction names have entries ---------------- */
  // Every name here has an element with id=isaId(name) on shelf/isa.html (tools/linkcheck.py checks it).
  const ISA = new Set(('lui auipc jal jalr beq bne blt bge bltu bgeu lb lh lw lbu lhu sb sh sw ' +
    'addi slti sltiu xori ori andi slli srli srai add sub sll slt sltu xor srl sra or and ' +
    'ecall ebreak fence mul mulh mulhsu mulhu div divu rem remu ' +
    'csrrw csrrs csrrc csrrwi csrrsi csrrci wfi mret amoadd.w lr.w sc.w ' +
    'li la lla mv not neg nop j jr call tail ret beqz bnez blez bgez bltz bgtz bgt ble bgtu bleu ' +
    'seqz snez csrr csrw zext.b').split(/\s+/));
  const isaId = name => name.toLowerCase().replace(/\./g, '-');
  function isaHref(name) { return rootPath() + '/shelf/isa.html#' + isaId(name); }

  /* ---------------- syntax highlighting ---------------- */
  const words = s => new Set(s.split(/\s+/).filter(Boolean));
  const C_KW = words('auto break case continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef union while volatile const _Alignof _Static_assert __attribute__ __asm__ asm alignof');
  const C_TYPES = words('void char short int long float double signed unsigned bool _Bool size_t ssize_t ptrdiff_t uintptr_t intptr_t uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t va_list');
  const C_CONSTS = words('NULL true false INT_MIN INT_MAX UINT_MAX');
  const REGS = new Set(['zero', 'ra', 'sp', 'gp', 'tp', 'fp', 'pc',
    't0', 't1', 't2', 't3', 't4', 't5', 't6', 's0', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11',
    'a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'mhartid', 'mstatus', 'mtvec', 'mepc', 'mcause', 'mtval', 'mie', 'mip', 'mscratch', 'satp']
    .concat(Array.from({ length: 32 }, (_, i) => 'x' + i)));
  const LD_KW = words('ENTRY SECTIONS ALIGN KEEP PROVIDE PROVIDE_HIDDEN MEMORY OUTPUT_ARCH OUTPUT_FORMAT NOLOAD ORIGIN LENGTH ADDR SIZEOF DISCARD');

  const T = (c, t) => ({ c, t });
  const RE_C = /(\/\/[^\n]*)|(\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*"?)|('(?:[^'\\\n]|\\.){0,8}')|(\b0[xX][\da-fA-F]+[uUlL]*\b|\b\d+(?:\.\d+)?[uUlLfF]*\b)|([A-Za-z_][A-Za-z0-9_]*)|(\s+)|([\s\S])/gy;

  function tokC(src) {
    const toks = [];
    // Preprocessor lines first, line by line.
    const lines = src.split(/(\n)/);
    for (const line of lines) {
      if (line === '\n') { toks.push(T('', '\n')); continue; }
      const pp = line.match(/^(\s*#\s*\w+)(.*)$/);
      if (pp) {
        toks.push(T('pp', pp[1]));
        const rest = pp[2];
        const m = rest.match(/^(\s*)(<[^>]*>|"[^"]*")(.*)$/);
        if (m) { toks.push(T('', m[1]), T('str', m[2])); toks.push(...tokCLine(m[3])); }
        else toks.push(...tokCLine(rest));
        continue;
      }
      toks.push(...tokCLine(line));
    }
    return toks;
  }
  let cInComment = false;
  function tokCLine(src) {
    const toks = [];
    // Continue a block comment that started on an earlier line.
    if (cInComment) {
      const end = src.indexOf('*/');
      if (end < 0) { toks.push(T('com', src)); return toks; }
      toks.push(T('com', src.slice(0, end + 2)));
      src = src.slice(end + 2);
      cInComment = false;
    }
    RE_C.lastIndex = 0;
    let m;
    while (RE_C.lastIndex < src.length && (m = RE_C.exec(src))) {
      const t = m[0];
      if (m[1]) toks.push(T('com', t));
      else if (m[2]) toks.push(T('com', t));
      else if (m[3] || m[4]) toks.push(T('str', t));
      else if (m[5]) toks.push(T('num', t));
      else if (m[6]) {
        let c = '';
        const next = src.slice(RE_C.lastIndex).match(/^\s*\(/);
        if (C_KW.has(t)) c = 'kw';
        else if (C_TYPES.has(t)) c = 'type';
        else if (C_CONSTS.has(t)) c = 'const';
        else if (next) c = 'fn';
        toks.push(T(c, t));
      } else if (m[8] === '/' && src[RE_C.lastIndex] === '*') {
        // An unterminated block comment: the rest of the line is a comment.
        toks.push(T('com', src.slice(RE_C.lastIndex - 1)));
        cInComment = true;
        break;
      } else toks.push(T('', t));
    }
    return toks;
  }

  // One line of assembly source, objdump output or a QEMU trace.
  const RE_ASM_OPS = /(#[^\n]*|\/\/[^\n]*)|("(?:[^"\\]|\\.)*")|('(?:[^'\\]|\\.)')|(%(?:hi|lo|pcrel_hi|pcrel_lo)\b)|(<[^>]*>)|(-?\b0[xX][\da-fA-F]+\b|-?\b\d+\b[fb]?)|([A-Za-z_.$][\w.$]*)|(\s+)|([\s\S])/gy;
  function tokAsmLine(line) {
    const toks = [];
    let rest = line;
    let m;
    // QEMU trace separators and headers
    if (/^-{4,}$/.test(rest.trim()) || /^IN:\s*$/.test(rest.trim())) return [T('dim', rest)];
    // objdump symbol header: "80000000 <_start>:"
    if ((m = rest.match(/^([0-9a-f]{8}) (<[^>]+>:)\s*$/))) return [T('addr', m[1]), T('', ' '), T('label', m[2])];
    // objdump or QEMU address column: "80000000: 100002b7     \t" or "0x00001000:  00000297          "
    if ((m = rest.match(/^(\s*(?:0x)?[0-9a-f]{4,16}:)(\s+)((?:[0-9a-f]{8}|[0-9a-f]{4}))?(\s*)/))) {
      toks.push(T('addr', m[1]), T('', m[2]));
      if (m[3]) toks.push(T('hexenc', m[3]));
      toks.push(T('', m[4]));
      rest = rest.slice(m[0].length);
    }
    // labels at the start of a line ("loop:", "1:", ".LBB0_2:")
    if ((m = rest.match(/^(\s*)([A-Za-z_.$][\w.$]*:|\d+:)/))) {
      toks.push(T('', m[1]), T('label', m[2]));
      rest = rest.slice(m[0].length);
    }
    // leading space, then a directive or a mnemonic
    if ((m = rest.match(/^(\s*)(\.[A-Za-z_][\w.]*|[a-z][a-z0-9]*(?:\.[a-z0-9]+)*)(?=\s|$)/))) {
      toks.push(T('', m[1]));
      if (m[2][0] === '.') toks.push(T('dir', m[2]));
      else toks.push(T(ISA.has(m[2]) ? 'mnlink' : 'mn', m[2]));
      rest = rest.slice(m[0].length);
    }
    RE_ASM_OPS.lastIndex = 0;
    while (RE_ASM_OPS.lastIndex < rest.length && (m = RE_ASM_OPS.exec(rest))) {
      const t = m[0];
      if (m[1]) toks.push(T('com', t));
      else if (m[2] || m[3]) toks.push(T('str', t));
      else if (m[4]) toks.push(T('fn', t));
      else if (m[5]) toks.push(T('label', t));
      else if (m[6]) toks.push(T('num', t));
      else if (m[7]) toks.push(T(REGS.has(t) ? 'reg' : '', t));
      else toks.push(T('', t));
    }
    return toks;
  }
  function tokAsm(src) {
    const toks = [];
    src.split('\n').forEach((line, i) => { if (i) toks.push(T('', '\n')); toks.push(...tokAsmLine(line)); });
    return toks;
  }

  const RE_LD = /(\/\*[\s\S]*?\*\/)|(\b0[xX][\da-fA-F]+\b|\b\d+\b)|(\.[A-Za-z_][\w.]*)|([A-Za-z_][\w]*)|(\s+)|([\s\S])/gy;
  function tokLd(src) {
    const toks = [];
    RE_LD.lastIndex = 0;
    let m;
    while (RE_LD.lastIndex < src.length && (m = RE_LD.exec(src))) {
      const t = m[0];
      if (m[1]) toks.push(T('com', t));
      else if (m[2]) toks.push(T('num', t));
      else if (m[3]) toks.push(T('dir', t));
      else if (m[4]) toks.push(T(LD_KW.has(t) ? 'kw' : (/^__|^_[a-z]/.test(t) ? 'var' : ''), t));
      else if (t === '.') toks.push(T('kw', t));
      else toks.push(T('', t));
    }
    return toks;
  }

  function tokMakeLine(line) {
    const toks = [];
    let m;
    if (/^\s*#/.test(line)) return [T('com', line)];
    let code = line, comment = '';
    const hash = line.search(/(^|[^\\$])#/);
    if (hash >= 0) { const cut = line.indexOf('#', hash); code = line.slice(0, cut); comment = line.slice(cut); }
    if ((m = code.match(/^(\t|⇥)/))) {
      toks.push(T('tab', m[1]));
      code = code.slice(m[0].length);
    } else if ((m = code.match(/^([A-Za-z_][\w]*)(\s*)(:=|\?=|\+=|=)/))) {
      toks.push(T('var', m[1]), T('', m[2]), T('kw', m[3]));
      code = code.slice(m[0].length);
    } else if ((m = code.match(/^([^:=\s][^:=]*?)(:)(?!=)/))) {
      toks.push(T(m[1].trim().startsWith('.') ? 'dir' : 'label', m[1]), T('', m[2]));
      code = code.slice(m[0].length);
    }
    const re = /(\$\((?:wildcard|patsubst|subst|shell|filter|notdir|addprefix|basename)\b)|(\$\([A-Za-z_][\w]*\)|\$[@<^*?])|([\s\S])/gy;
    re.lastIndex = 0;
    while (re.lastIndex < code.length && (m = re.exec(code))) {
      if (m[1]) toks.push(T('', '$('), T('fn', m[1].slice(2)));
      else if (m[2]) toks.push(T('var', m[2]));
      else toks.push(T('', m[3]));
    }
    if (comment) toks.push(T('com', comment));
    return toks;
  }
  function tokMake(src) {
    const toks = [];
    src.split('\n').forEach((line, i) => { if (i) toks.push(T('', '\n')); toks.push(...tokMakeLine(line)); });
    return toks;
  }

  // Shell commands. In a 'term' block, lines starting with "$ " are commands; the rest is output.
  function tokShLine(line) {
    const toks = [];
    if (/^\s*#/.test(line)) return [T('com', line)];
    const re = /(#[^\n]*)|("(?:[^"\\]|\\.)*"|'[^']*')|(\s--?[A-Za-z][\w,=.:-]*)|(\s+)|([^\s"'#]+)/gy;
    let m, first = true;
    re.lastIndex = 0;
    while (re.lastIndex < line.length && (m = re.exec(line))) {
      if (m[1]) toks.push(T('com', m[1]));
      else if (m[2]) toks.push(T('str', m[2]));
      else if (m[3]) toks.push(T('dir', m[3]));
      else if (m[4]) toks.push(T('', m[4]));
      else {
        toks.push(T(first ? 'fn' : '', m[5]));
        if (first) first = false;
        if (/^(\||&&|;)$/.test(m[5])) first = true;
      }
    }
    return toks;
  }

  function highlight(src, lang) {
    cInComment = false;
    switch (lang) {
      case 'c': return tokC(src);
      case 'asm': case 'dis': return tokAsm(src);
      case 'ld': return tokLd(src);
      case 'make': return tokMake(src);
      case 'sh': return src.split('\n').flatMap((l, i) => (i ? [T('', '\n')] : []).concat(tokShLine(l)));
      default: return [T('', src)];
    }
  }

  function tokHtml(tok) {
    if (tok.c === 'mnlink') return `<a class="tok-mn" href="${isaHref(tok.t)}" title="${esc(tok.t)} on the instruction shelf">${esc(tok.t)}</a>`;
    if (tok.c === 'tab') return '<span class="tok-dim" title="a Tab character: make insists on it">→</span>\t';
    return tok.c ? `<span class="tok-${tok.c}">${esc(tok.t)}</span>` : esc(tok.t);
  }

  // Returns an array of HTML strings, one per line.
  function highlightLines(src, lang) {
    const lines = [''];
    for (const tok of highlight(src, lang)) {
      if (tok.c === 'mnlink' || tok.c === 'tab') { lines[lines.length - 1] += tokHtml(tok); continue; }
      const parts = tok.t.split('\n');
      parts.forEach((p, i) => {
        if (i > 0) lines.push('');
        if (p) lines[lines.length - 1] += tokHtml({ c: tok.c, t: p });
      });
    }
    return lines;
  }

  const LANG_LABEL = { c: 'C', asm: 'RISC-V asm', dis: 'Disassembly', ld: 'Linker script', make: 'Makefile', sh: 'Shell', term: 'Terminal', out: 'Output', qemu: 'QEMU', text: 'Text' };

  function renderCode(script) {
    const lang = script.dataset.lang || 'c';
    // Woven snippets keep their indentation: it's part of the file they go in.
    const src = script.dataset.weave ? script.textContent.replace(/^\n+|\s+$/g, '') : dedent(script.textContent);
    const lineSet = spec => {
      const out = new Set();
      (spec || '').split(',').filter(Boolean).forEach(r => {
        const [a, b] = r.split('-').map(Number);
        for (let i = a; i <= (b || a); i++) out.add(i);
      });
      return out;
    };
    const hl = lineSet(script.dataset.hl), dim = lineSet(script.dataset.dim);   // dim: code that's already there
    const fig = el('figure', { class: 'code-block lang-' + lang + (/^(out|text|qemu)$/.test(lang) ? ' output' : '') + (lang === 'term' ? ' prompt' : '') });
    const cap = el('figcaption', null,
      el('span', { class: 'lang-tag ' + (lang === 'term' ? 'sh' : /^(out|text|qemu)$/.test(lang) ? 'out' : lang), text: script.dataset.tag || LANG_LABEL[lang] || lang }),
      el('span', { class: 'title', text: script.dataset.title || '' }));
    if (script.dataset.note) cap.append(el('span', { class: 'note', text: script.dataset.note }));
    fig.append(cap);
    const code = el('code');
    let lines;
    let cmdLines = new Set();
    if (lang === 'term') {
      lines = src.split('\n').map((l, i) => {
        if (l.startsWith('$ ')) { cmdLines.add(i); return highlightLines(l.slice(2), 'sh')[0]; }
        return esc(l);
      });
    } else lines = highlightLines(src, lang);
    lines.forEach((l, i) => {
      const span = el('span', { class: 'ln' + (hl.has(i + 1) ? ' hl' : '') + (dim.has(i + 1) ? ' dim' : '') + (cmdLines.has(i) ? ' cmdline' : '') });
      span.innerHTML = l || '';
      code.append(span);
    });
    fig.append(el('pre', null, code));
    if (script.dataset.numbers === 'true' || (lines.length > 14 && !script.closest('.book') && script.dataset.numbers !== 'false' && !/^(out|text|qemu|term|dis)$/.test(lang)))
      fig.classList.add('numbered');
    script.replaceWith(fig);
    return fig;
  }

  // Inline code: <code class="i">addi</code> becomes a link to the ISA shelf entry.
  // <code data-lang="asm">...</code> and .walk rows are highlighted in place.
  function initInlineCode() {
    $$('code.i').forEach(c => {
      const name = (c.dataset.isa || c.textContent.trim().split(/\s+/)[0]).toLowerCase();
      if (!ISA.has(name)) { console.warn('CinderOS: no ISA entry for', name); return; }
      if (c.closest('a')) return;
      const a = el('a', { href: isaHref(name), class: 'isa-link', title: name + ' on the instruction shelf' });
      c.replaceWith(a);
      a.append(c);
    });
    $$('code[data-lang], .walk .row > code').forEach(c => {
      const lang = c.dataset.lang || c.closest('.walk')?.dataset.lang || 'asm';
      const src = c.textContent.replace(/^\n+|\s+$/g, '');
      c.innerHTML = highlightLines(src, lang).join('\n');
    });
  }

  /* ---------------- quizzes ---------------- */
  function cardHead(card, kindText) {
    let head = $(':scope > .card-head', card);
    if (!head) { head = el('div', { class: 'card-head' }); card.prepend(head); }
    if (!$('.kind', head)) head.prepend(el('span', { class: 'kind', text: kindText }));
    let status = $('.card-status', head);
    if (!status) { status = el('span', { class: 'card-status' }); head.append(status); }
    return status;
  }
  function setStatus(status, ok, text) {
    status.className = 'card-status ' + (ok === true ? 'ok' : ok === false ? 'no' : '');
    status.textContent = text;
  }
  function initQuiz(card) {
    card.classList.add('card');
    const status = cardHead(card, card.dataset.kind || 'Predict');
    const answer = Number(card.dataset.answer);
    const id = card.dataset.id;
    const opts = $('ol.options', card);
    const buttons = [];
    Array.from(opts.children).forEach((li, i) => {
      const b = el('button', { class: 'opt', type: 'button', 'data-letter': 'ABCDEFG'[i] });
      b.append(el('span', { class: 'opt-text', html: li.innerHTML }));
      li.replaceChildren(b);
      buttons.push(b);
      b.addEventListener('click', () => choose(i));
    });
    let reset;
    function choose(i) {
      buttons.forEach((b, j) => {
        b.disabled = true;
        if (j === answer) b.classList.add('correct');
        else if (j === i) b.classList.add('wrong');
      });
      const ok = i === answer;
      setStatus(status, ok, ok ? 'Correct' : 'Not quite: see why');
      $(':scope > .explain', card)?.classList.add('show');
      if (id) {
        const prev = state.q[id];
        state.q[id] = { first: prev ? prev.first : ok, solved: true };
        save(); updateScore();
      }
      if (!reset) {
        reset = el('button', { class: 'btn ghost small', type: 'button', text: 'Try again' });
        reset.addEventListener('click', () => {
          buttons.forEach(b => { b.disabled = false; b.classList.remove('correct', 'wrong'); });
          setStatus(status, null, '');
          $(':scope > .explain', card)?.classList.remove('show');
        });
        opts.after(el('div', { class: 'row-actions' }, reset));
      }
    }
  }

  /* ---------------- tasks (checked by check.py on the learner's Mac) ---------------- */
  function initTask(task) {
    const id = task.dataset.id;
    const chapter = task.dataset.check;
    const cb = el('input', { type: 'checkbox' });
    cb.checked = !!state.task[id];
    const label = el('label', { class: 'task-tick' + (cb.checked ? ' on' : '') }, cb,
      el('span', { html: chapter ? `<code>python3 check.py ${esc(chapter)}</code> passed` : 'Done' }));
    cb.addEventListener('change', () => {
      if (cb.checked) state.task[id] = document.body.dataset.lesson || true; else delete state.task[id];
      label.classList.toggle('on', cb.checked);
      save(); updateScore();
    });
    const anchor = $(':scope > .tick-here', task);
    if (anchor) anchor.replaceWith(label); else task.append(label);
  }

  /* ---------------- the rvsim stepper (assets/rvsim.js, built separately) ---------------- */
  function initSims() {
    const sims = $$('.rvsim[data-check]');
    sims.forEach(s => {
      const id = s.dataset.id;
      const status = el('div', { class: 'sim-status', 'data-for': id });
      const setText = () => {
        const done = !!state.sim[id];
        status.classList.toggle('ok', done);
        status.textContent = done ? 'Exercise passed (saved in this browser)' : 'Exercise: run your code until the check passes';
      };
      setText();
      s.after(status);
      s._setStatus = setText;
    });
    document.addEventListener('rvsim:pass', e => {
      const id = e.detail && e.detail.id;
      if (!id) return;
      const s = $$('.rvsim').find(n => n.dataset.id === id);
      if (!s || !s.dataset.check) return;
      if (!state.sim[id]) { state.sim[id] = document.body.dataset.lesson || true; save(); updateScore(); }
      if (s._setStatus) s._setStatus();
    });
    // If the stepper script did not load, show each program as plain highlighted code instead.
    window.addEventListener('load', () => setTimeout(() => {
      $$('.rvsim').forEach(s => {
        const kids = Array.from(s.children).filter(k => k.tagName !== 'SCRIPT');
        if (kids.length) return;
        const src = $('script[type="text/plain"]', s);
        if (!src) return;
        const sc = el('script', { type: 'text/x-code', 'data-lang': 'asm', 'data-title': s.dataset.id || '' });
        sc.textContent = src.textContent;
        const box = el('div', { class: 'rvsim-fallback' },
          el('p', { class: 'note', text: 'The stepper (assets/rvsim.js) did not load, so this program is shown as plain code. Serve the folder with python3 -m http.server and reload.' }), sc);
        s.append(box);
        renderCode(sc);
      });
    }, 1500));
  }

  /* ---------------- page chrome ---------------- */
  function lessonById(id) { return LESSONS.find(l => l.id === id); }
  function chLabel(ch) { return ch === 'shelf' ? 'The shelf' : `Chapter ${minus(ch)}`; }
  const minus = n => String(n).replace('-', '−');
  function lessonNum(l) { return l.ch === 'shelf' ? 'S' + l.n : `${minus(l.ch)}.${l.n}`; }
  const LOGO = '<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><rect x="1" y="1" width="30" height="30" rx="8" fill="#2b2c31" stroke="#4a4b52"/><path d="M16 5c1.5 4.5 6.5 7 6.5 13a6.5 6.5 0 0 1-13 0c0-3 1.6-4.8 3-6.2.3 2 1.2 3.2 2.4 3.7C14.3 12 15.2 8.6 16 5z" fill="#e0894a"/><path d="M16 15.5c.8 2 3 3 3 5.5a3 3 0 0 1-6 0c0-1.6.9-2.4 1.6-3.1.1.9.6 1.4 1.1 1.6-.2-1.4-.1-2.7.3-4z" fill="#f3c26b"/></svg>';

  function buildTopbar() {
    if ($('.topbar')) return;
    const root = rootPath();
    const lesson = lessonById(document.body.dataset.lesson);
    const crumbs = el('div', { class: 'crumbs' });
    if (lesson) crumbs.innerHTML = `${esc(chLabel(lesson.ch))} &nbsp;/&nbsp; <b>${esc(lesson.title)}</b>`;
    const page = document.body.dataset.page;
    const nav = el('nav', { class: 'topnav' },
      el('a', { href: root + '/index.html', text: 'Course', class: page === 'home' ? 'on' : '' }),
      el('a', { href: root + '/roadmap.html', text: 'Roadmap', class: page === 'roadmap' ? 'on' : '' }),
      el('a', { href: root + '/shelf/toolbox.html', text: 'Toolbox', class: document.body.dataset.lesson === 'shelf-tools' ? 'on' : '' }),
      el('a', { href: root + '/shelf/isa.html', text: 'Instructions', class: document.body.dataset.lesson === 'shelf-isa' ? 'on' : '' }));
    const bar = el('header', { class: 'topbar' },
      el('a', { class: 'brand', href: root + '/index.html', html: LOGO + '<span>CinderOS <span class="sub">· an OS from the reset vector up</span></span>' }),
      crumbs, nav);
    document.body.prepend(bar);
  }

  function buildToc() {
    const main = $('main.lesson');
    if (!main) return;
    let toc = $('nav.toc');
    if (!toc) { toc = el('nav', { class: 'toc', 'aria-label': 'On this page' }); main.before(toc); }
    toc.append(el('div', { class: 'toc-title', text: 'On this page' }));
    const heads = $$('h2', main);
    const links = [];
    heads.forEach(h => {
      if (!h.id) h.id = slug(h.textContent);
      const step = $('.step-label', h);
      const title = Array.from(h.childNodes).filter(n => !(n.classList && n.classList.contains('step-label'))).map(n => n.textContent).join('').trim();
      const a = el('a', { href: '#' + h.id });
      if (step) a.append(el('span', { class: 'toc-step', text: step.textContent.trim() }));
      a.append(title);
      toc.append(a); links.push(a);
    });
    const lesson = lessonById(document.body.dataset.lesson);
    if (lesson) {
      const wrap = el('div', { class: 'toc-lessons' }, el('div', { class: 'toc-title', text: lesson.ch === 'shelf' ? 'The shelf' : 'All lessons' }));
      LESSONS.filter(l => (lesson.ch === 'shelf') === (l.ch === 'shelf')).forEach(l => {
        const a = el('a', { href: rootPath() + '/' + l.href, class: l.id === lesson.id ? 'current' : '' });
        if (state.done[l.id]) a.append(el('span', { class: 'tick', text: '✓' }));
        a.append(`${lessonNum(l)} ${l.title}`);
        wrap.append(a);
      });
      toc.append(wrap);
    }
    if ('IntersectionObserver' in window && heads.length) {
      const io = new IntersectionObserver(entries => {
        entries.forEach(en => {
          if (en.isIntersecting) links.forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#' + en.target.id));
        });
      }, { rootMargin: '-80px 0px -70% 0px' });
      heads.forEach(h => io.observe(h));
    }
  }

  let scoreEl = null;
  function pageCounts() {
    const main = $('main.lesson') || document;
    return {
      tasks: $$('.task[data-id]', main).map(n => n.dataset.id),
      sims: $$('.rvsim[data-check]', main).map(n => n.dataset.id),
      quizzes: $$('.quiz[data-id]', main).map(n => n.dataset.id),
    };
  }
  function updateScore() {
    if (!scoreEl) return;
    const c = pageCounts();
    const parts = [];
    if (c.tasks.length) parts.push(`Task: ${c.tasks.filter(id => state.task[id]).length}/${c.tasks.length} checked`);
    if (c.sims.length) parts.push(`Stepper exercises: ${c.sims.filter(id => state.sim[id]).length}/${c.sims.length} passed`);
    if (c.quizzes.length) parts.push(`Questions: ${c.quizzes.filter(id => state.q[id]).length}/${c.quizzes.length} answered`);
    scoreEl.textContent = parts.join(' · ');
  }

  function buildFooter() {
    const main = $('main.lesson');
    const lesson = lessonById(document.body.dataset.lesson);
    if (!main || !lesson) return;
    const track = LESSONS.filter(l => (l.ch === 'shelf') === (lesson.ch === 'shelf'));
    const idx = track.indexOf(lesson);
    const prev = track[idx - 1], next = track[idx + 1];
    const root = rootPath();
    const btn = el('button', { class: 'btn', type: 'button' });
    const setBtn = () => {
      const d = !!state.done[lesson.id];
      btn.textContent = d ? '✓ Lesson complete' : 'Mark lesson complete';
      btn.className = 'btn ' + (d ? '' : 'primary');
    };
    setBtn();
    btn.addEventListener('click', () => {
      if (state.done[lesson.id]) delete state.done[lesson.id]; else state.done[lesson.id] = true;
      save(); setBtn();
    });
    scoreEl = el('span', { class: 'score' });
    const pager = el('div', { class: 'pager' });
    if (prev) pager.append(el('a', { class: 'prev', href: root + '/' + prev.href, html: `<small>← Previous</small>${esc(lessonNum(prev) + ' ' + prev.title)}` }));
    if (next) pager.append(el('a', { class: 'next', href: root + '/' + next.href, html: `<small>Next →</small>${esc(lessonNum(next) + ' ' + next.title)}` }));
    else if (lesson.ch !== 'shelf') pager.append(el('a', { class: 'next', href: root + '/roadmap.html', html: '<small>Next up (being written) →</small>Chapter 4: Traps' }));
    else pager.append(el('a', { class: 'next', href: root + '/index.html', html: '<small>Done →</small>Back to the course' }));
    main.append(el('div', { class: 'lesson-footer' }, el('div', { class: 'complete-row' }, btn, scoreEl), pager));
    const c = pageCounts();
    state.totals[lesson.id] = { tasks: c.tasks.length, sims: c.sims.length, quizzes: c.quizzes.length };
    save();
    updateScore();
  }

  function lessonProgress(l) {
    const t = state.totals[l.id];
    if (!t) return state.done[l.id] ? 'Done' : 'Not started';
    const bits = [];
    if (t.tasks) bits.push(`${Object.values(state.task).filter(v => v === l.id).length}/${t.tasks} task checked`);
    if (t.sims) bits.push(`${Object.values(state.sim).filter(v => v === l.id).length}/${t.sims} stepper exercises`);
    if (!bits.length) return state.done[l.id] ? 'Done' : 'Opened';
    return bits.join(' · ') + (state.done[l.id] ? ' · done' : '');
  }

  function lessonCard(l) {
    return el('a', { class: 'lesson-card' + (state.done[l.id] ? ' done' : ''), href: l.href },
      el('span', { class: 'num', text: state.done[l.id] ? '✓' : lessonNum(l) }),
      el('div', null, el('h3', { text: l.title }), el('p', { text: l.blurb }), el('div', { class: 'prog', text: lessonProgress(l) })));
  }

  function buildIndex() {
    const host = $('#lesson-index');
    if (!host) return;
    CHAPTERS.forEach(c => {
      const ls = LESSONS.filter(l => l.ch === c.ch);
      const sec = el('section', { class: 'part' });
      const head = el('div', { class: 'part-head' },
        el('span', { class: 'part-num', text: 'Chapter ' + minus(c.ch) }), el('h2', { text: c.title }));
      if (!c.live) head.append(el('span', { class: 'soon', text: 'not written yet' }));
      sec.append(head);
      const list = el('div', { class: 'lesson-list' });
      if (ls.length) ls.forEach(l => list.append(lessonCard(l)));
      else list.append(el('div', { class: 'lesson-card planned', 'aria-disabled': 'true' },
        el('span', { class: 'num', text: String(c.ch) }),
        el('div', null, el('h3', { text: c.title }), el('p', { text: c.builds }), el('div', { class: 'prog', text: 'Planned: see the roadmap' }))));
      sec.append(list);
      host.append(sec);
    });
    const shelf = el('section', { class: 'part shelf' },
      el('div', { class: 'part-head' }, el('span', { class: 'part-num', text: 'Reference' }), el('h2', { text: 'The shelf' })),
      el('p', { class: 'part-note', text: 'Not prerequisites. Lessons link here when you need a piece; come back whenever something stops making sense.' }));
    const list = el('div', { class: 'lesson-list' });
    LESSONS.filter(l => l.ch === 'shelf').forEach(l => list.append(lessonCard(l)));
    shelf.append(list);
    host.append(shelf);
    const reset = $('#reset-progress');
    if (reset) reset.addEventListener('click', e => {
      e.preventDefault();
      if (confirm('Reset all progress (lessons, task ticks, stepper exercises, questions) saved in this browser?')) {
        try { localStorage.removeItem(KEY); } catch (err) { }
        location.reload();
      }
    });
    const summary = $('#progress-summary');
    if (summary) {
      const main = LESSONS.filter(l => l.ch !== 'shelf');
      const done = main.filter(l => state.done[l.id]).length;
      // Only tasks with a check.py check count here; other tasks are ticked by hand.
      const CHECKED = ['ch0-task', 'ch0-reset-task', 'ch1-calls-task', 'ch1-stack-task', 'ch1-convention-task', 'ch1-cc-task', 'ch2-boot-task', 'ch2-sections-task', 'ch2-linker-task', 'ch2-make-task', 'ch2-uart-task', 'ch2-task', 'ch3-task', 'ch3-strings-task', 'ch3-varargs-task', 'ch3-numbers-task', 'ch3-printf-task'];
      const tasks = CHECKED.filter(id => state.task[id]).length, sims = Object.keys(state.sim).length;
      summary.textContent = `${done}/${main.length} lessons complete · ${tasks}/${CHECKED.length} chapter checks ticked · ${sims} stepper exercises passed`;
    }
  }

  function buildRoadmap() {
    const host = $('#roadmap');
    if (!host) return;
    const groups = [[-1, 'If assembly is new to you'], [0, 'Boot and talk'], [4, 'Take control of the CPU'], [7, 'Memory'], [9, 'Processes'], [12, 'Devices and storage'], [16, 'A system you can use']];
    CHAPTERS.forEach(c => {
      const g = groups.find(x => x[0] === c.ch);
      if (g) host.append(el('div', { class: 'milestone', text: g[1] }));
      const ls = LESSONS.filter(l => l.ch === c.ch);
      const stop = el('div', { class: 'stop ' + (c.live ? 'live' : 'planned'), id: 'ch' + c.ch },
        el('h3', { html: `<span class="n">${minus(c.ch)}</span>${esc(c.title)}${c.live ? '' : '<span class="tag">not written yet</span>'}` }),
        el('p', { text: c.text }),
        el('p', { class: 'builds', html: '<b>You build:</b> ' + esc(c.builds) }));
      if (ls.length) stop.append(el('p', { class: 'links', html: ls.map(l => `<a href="${esc(l.href)}">${esc(lessonNum(l) + ' ' + l.title)}</a>`).join(' · ') }));
      host.append(stop);
    });
  }

  /* ---------------- boot ---------------- */
  function boot() {
    buildTopbar();
    $$('script[type="text/x-code"]').forEach(renderCode);
    initInlineCode();
    $$('.quiz').forEach(initQuiz);
    $$('.task[data-id]').forEach(initTask);
    initSims();
    buildToc();
    buildFooter();
    buildIndex();
    buildRoadmap();
    if (location.hash) { const t = document.getElementById(location.hash.slice(1)); if (t) setTimeout(() => t.scrollIntoView(), 0); }
  }

  window.CinderOS = { LESSONS, CHAPTERS, ISA, state, save, highlightLines, renderCode, isaHref };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
