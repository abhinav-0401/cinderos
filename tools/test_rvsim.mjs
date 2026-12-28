// Tests for assets/rvsim.js: encoding parity with LLVM, and execution.
//
//   node tools/test_rvsim.mjs
//
// Part 1 assembles a corpus that uses every RV32I/M instruction and every
// pseudo-instruction, both with rvsim.js and with the real toolchain
// (clang -c, then ld.lld at the same addresses), and compares every byte of
// .text and .data. The toolchain's output is saved to tools/fixtures/ so the
// test still runs on a machine without LLVM.
// Part 2 runs every program on sim-playground.html and checks its result,
// plus edge cases: division by zero, overflow, sign extension, x0, branches,
// traps, undo and the assembler's error messages.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
// $LLVM if set, else Homebrew (Mac), else apt.llvm.org's clang 21 (Linux).
const LLVM = process.env.LLVM || ['/opt/homebrew/opt/llvm/bin', '/usr/lib/llvm-21/bin'].find(d => fs.existsSync(`${d}/clang`)) || '/opt/homebrew/opt/llvm/bin';
const LLD = fs.existsSync('/opt/homebrew/bin/ld.lld') ? '/opt/homebrew/bin/ld.lld' : `${LLVM}/ld.lld`;
const FIXTURE = path.join(HERE, 'fixtures', 'rvsim_encodings.json');

// Load rvsim.js the way a browser would (a plain script), but with no DOM.
const ctx = { module: { exports: {} }, console, BigInt, Math };
ctx.globalThis = ctx;
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'assets', 'rvsim.js'), 'utf8'), ctx, { filename: 'rvsim.js' });
const RV = ctx.module.exports;

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.message).split('\n').join('\n     ')}`); }
}
function eq(got, want, what) {
  if (got !== want) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}
function ok(cond, what) { if (!cond) throw new Error(what); }
const hex = (v) => '0x' + (v >>> 0).toString(16).padStart(8, '0');

// ---------------------------------------------------------------------------
// Part 1: encoding parity with clang + ld.lld
// ---------------------------------------------------------------------------

const CORPUS = String.raw`
    .text
    .globl _start
    .equ  BIG, 0x12345
_start:
back2:
    # --- R-type (base) ---
    add   a0, a1, a2
    sub   t0, t1, t2
    sll   s0, s1, a3
    slt   x31, x30, x29
    sltu  s11, s10, s9
    xor   a4, a5, a6
    srl   a7, s2, s3
    sra   s4, s5, s6
    or    s7, s8, t3
    and   t4, t5, t6
    add   zero, ra, sp
    add   gp, tp, fp
    # --- M extension ---
    mul    a0, a1, a2
    mulh   a0, a1, a2
    mulhsu t0, t1, t2
    mulhu  s0, s1, a0
    div    a3, a4, a5
    divu   a6, a7, s2
    rem    s3, s4, s5
    remu   x1, x2, x3
    # --- I-type arithmetic ---
    addi  a0, a1, -2048
    addi  a0, a1, 2047
    addi  sp, sp, -16
    slti  t0, t1, -1
    sltiu t0, t1, 1
    xori  a0, a0, -1
    ori   a0, a0, 0x7ff
    andi  a0, a0, 0xff
    addi  a0, a0, 'A'
    addi  a0, a0, '\n'
    addi  a0, a0, (1 << 4) | 3
    slli  a0, a1, 0
    slli  a0, a1, 31
    srli  t0, t1, 7
    srai  s0, s1, 1
    srai  s0, s1, 31
    # --- U-type ---
    lui   a0, 0
    lui   a0, 0xfffff
    lui   a0, BIG
    auipc a0, 0x12345
    auipc t0, 0
    lui   a0, %hi(var)
    addi  a0, a0, %lo(var)
    lw    a1, %lo(var)(a0)
    sw    a1, %lo(var)(a0)
    # --- loads and stores ---
    lb    a0, -1(sp)
    lh    a0, 2(sp)
    lw    a0, 2047(s0)
    lbu   a0, 0(a1)
    lhu   a0, -2048(a1)
    lw    a0, (a1)
    sb    a0, 3(sp)
    sh    t0, -2(sp)
    sw    ra, 12(sp)
    sw    a0, -2048(sp)
    # --- branches, both directions ---
    beq   a0, a1, back2
    bne   a0, a1, near
    blt   a0, a1, back2
    bge   a0, a1, near
    bltu  a0, a1, back2
    bgeu  a0, a1, near
    # --- jumps ---
    jal   ra, fwd
    jal   zero, back2
    jal   fwd
    jalr  ra, 0(a0)
    jalr  ra, -4(a0)
    jalr  t0, a1, 12
    jalr  a0
    ecall
    ebreak
    # --- pseudo-instructions ---
    nop
    li    a0, 0
    li    a0, 1
    li    a0, -1
    li    a0, 2047
    li    a0, -2048
    li    a0, 2048
    li    a0, -2049
    li    a0, 0x800
    li    a0, 0x1000
    li    a0, 0x7c0
    li    a0, 0xf800
    li    a0, -4096
    li    a0, -0x10000
    li    a0, 0x3e000
    li    a0, 0x40000
    li    a0, 0xfff00000
    li    a0, 0x1e00
    li    a0, 0x80000800
    li    a0, 0x12345678
    li    a0, 0x12345800
    li    a0, 0x7fffffff
    li    a0, 0x80000000
    li    a0, 0xffffffff
    li    a0, 0xfffff800
    li    a0, -2147483648
    li    a0, BIG
    li    a0, 'Z'
    la    a0, var
    la    t1, fwd
    lla   a2, str
    lw    a0, var
    lb    a1, str
    sw    a0, var, t0
    sh    a0, var, t2
    mv    a0, a1
    not   t0, t1
    neg   s0, s1
    seqz  a0, a1
    snez  a0, a1
    sltz  a0, a1
    sgtz  a0, a1
    j     fwd
    j     back2
    jr    t0
    ret
    call  fn
    tail  fn
    beqz  a0, back2
    bnez  a0, near
    blez  a0, back2
    bgez  a0, near
    bltz  a0, back2
    bgtz  a0, near
    bgt   a0, a1, back2
    ble   a0, a1, near
    bgtu  a0, a1, back2
    bleu  a0, a1, near
near:
    # --- numeric local labels ---
1:  addi  a0, a0, 1
    bnez  a0, 1b
    j     1f
    nop
1:  j     1b
    # --- alignment and a big gap (branches near their range) ---
    .space 6
    .align 3
far_back:
    nop
    .space 3000
    .align 2
    beq   a0, a1, far_back
    bne   a0, a1, far_fwd
    .space 3800
far_fwd:
    call  far_back
fwd:
fn:
    ret

    .data
var:    .word 1, -1, 0x12345678, fwd
        .half 1, -2, 0xffff
        .byte 1, 255, -128, 'z'
        .align 2
str:    .ascii "ab\n"
        .asciz "hi\t\"x\"\\"
        .string "s"
        .byte 7
        .align 2
        .space 5
        .space 3, 0xaa
        .balign 4
        .word str, var + 4
`;

// Every mnemonic the corpus must exercise.
const MUST_COVER = Object.keys(RV.INSTR).concat(Object.keys(RV.PSEUDO));

function toolchainAssemble(src, dataBase) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvsim-'));
  try {
    fs.writeFileSync(path.join(dir, 'c.s'), src);
    execFileSync(`${LLVM}/clang`, ['--target=riscv32-unknown-elf', '-march=rv32im', '-mabi=ilp32', '-mno-relax', '-c', 'c.s', '-o', 'c.o'], { cwd: dir });
    execFileSync(LLD, ['-Ttext=0x80000000', `-Tdata=${hex(dataBase)}`, '--no-relax', '-e', '_start', 'c.o', '-o', 'c.elf'], { cwd: dir });
    const dis = execFileSync(`${LLVM}/llvm-objdump`, ['-d', '-z', '-M', 'no-aliases', 'c.elf'], { cwd: dir, encoding: 'utf8' });
    const dump = execFileSync(`${LLVM}/llvm-objdump`, ['-s', '-j', '.text', '-j', '.data', 'c.elf'], { cwd: dir, encoding: 'utf8' });
    // objdump -d: "80000000: 00c58533     \tadd\ta0, a1, a2" -> the instruction words and their text.
    const insns = [];
    for (const line of dis.split('\n')) {
      const m = /^\s*([0-9a-f]{8}):\s+([0-9a-f]{8})\s+(.*)$/.exec(line);
      if (m) insns.push([parseInt(m[1], 16), parseInt(m[2], 16), m[3].replace(/\s+/g, ' ').trim()]);
    }
    // objdump -s: " 80000000 33850c00 b3027340 ..." -> raw bytes per section.
    const sections = {};
    let cur = null;
    for (const line of dump.split('\n')) {
      const s = /^Contents of section (\S+):/.exec(line);
      if (s) { cur = sections[s[1]] = { base: null, bytes: [] }; continue; }
      const m = /^ ([0-9a-f]{8}) ((?:[0-9a-f]{2,8} ?){1,4})/.exec(line);
      if (m && cur) {
        if (cur.base === null) cur.base = parseInt(m[1], 16);
        for (const group of m[2].trim().split(' ')) for (let i = 0; i < group.length; i += 2) cur.bytes.push(parseInt(group.slice(i, i + 2), 16));
      }
    }
    return {
      dataBase,
      insns,
      textHex: Buffer.from(sections['.text'].bytes).toString('hex'),
      dataHex: Buffer.from(sections['.data'].bytes).toString('hex'),
      dataAddr: sections['.data'].base,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const mine = RV.assemble(CORPUS);
test('corpus assembles without errors', () => ok(mine.ok, JSON.stringify(mine.errors, null, 1)));

let expected = null;
const haveLLVM = fs.existsSync(`${LLVM}/clang`) && fs.existsSync(LLD);
if (haveLLVM && mine.ok) {
  expected = toolchainAssemble(CORPUS, mine.dataBase);
  fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
  const json = JSON.stringify({ note: 'Generated by tools/test_rvsim.mjs from clang + ld.lld; do not edit.', corpus: CORPUS, ...expected }, null, 0);
  if (!fs.existsSync(FIXTURE) || fs.readFileSync(FIXTURE, 'utf8') !== json) fs.writeFileSync(FIXTURE, json);
  console.log(`#    (expected bytes generated by ${LLVM}/clang and ${LLD})`);
} else if (fs.existsSync(FIXTURE)) {
  const fx = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  if (fx.corpus === CORPUS) { expected = fx; console.log('#    (LLVM not found: using tools/fixtures/rvsim_encodings.json)'); }
}

test('every base, M and pseudo mnemonic is in the corpus', () => {
  const used = new Set();
  for (const line of CORPUS.split('\n')) {
    const m = /^\s*(?:[\w.]+:\s*)*([a-z.]+)\b/.exec(line.replace(/#.*/, ''));
    if (m) used.add(m[1]);
  }
  const missing = MUST_COVER.filter((x) => !used.has(x));
  eq(missing.join(' '), '', 'mnemonics not covered');
});

test('encodings match clang/ld.lld for every instruction (.text, byte for byte)', () => {
  ok(expected, 'no LLVM toolchain and no matching fixture: cannot check encodings');
  const got = Buffer.from(mine.textBytes).toString('hex');
  if (got === expected.textHex) return;
  // Explain the first few differences instruction by instruction.
  const lines = [];
  for (const [addr, word, text] of expected.insns) {
    const r = mine.byAddr.get(addr);
    const o = addr - 0x80000000;
    const myWord = mine.textBytes[o] | (mine.textBytes[o + 1] << 8) | (mine.textBytes[o + 2] << 16) | (mine.textBytes[o + 3] << 24);
    if ((myWord >>> 0) !== word) {
      lines.push(`${hex(addr)}: clang ${hex(word)} (${text}), rvsim ${hex(myWord)}${r ? ' from line ' + r.line + ': ' + mine.lines[r.line - 1].text.trim() : ''}`);
      if (lines.length > 10) break;
    }
  }
  eq(got.length, expected.textHex.length, '.text size (hex chars)');
  throw new Error('mismatch:\n' + lines.join('\n'));
});

test('encodings match for every instruction (count of instruction words)', () => {
  ok(expected, 'no expected data');
  const real = expected.insns.filter(([, , t]) => !/unknown/.test(t) && !/^\.(word|byte|short)/.test(t));
  eq(mine.instrs.length, real.filter(([a]) => mine.byAddr.has(a)).length, 'instructions at matching addresses');
});

test('.data matches clang/ld.lld byte for byte, at the same address', () => {
  ok(expected, 'no expected data');
  eq(expected.dataAddr, mine.dataBase, '.data address');
  eq(Buffer.from(mine.dataBytes).toString('hex'), expected.dataHex, '.data bytes');
});

test('pseudo-instructions are marked with their expansion in the listing data', () => {
  const li = mine.lines.find((L) => /li\s+a0, 0x12345678/.test(L.text));
  eq(li.instrs.length, 2, 'li 0x12345678 expands to 2 instructions');
  eq(li.instrs[0].pseudo, 'li', 'pseudo name');
  eq(RV.disasm(RV.decode(li.instrs[0].word), li.instrs[0].addr), 'lui a0, 0x12345', 'first half');
  eq(RV.disasm(RV.decode(li.instrs[1].word), li.instrs[1].addr), 'addi a0, a0, 1656', 'second half');
  const add = mine.lines.find((L) => /^\s*add\s+a0, a1, a2/.test(L.text));
  eq(add.instrs[0].pseudo, null, 'add is not a pseudo');
});

test('decode(encode(x)) round-trips through disasm for the whole corpus', () => {
  for (const r of mine.instrs) {
    const d = RV.decode(r.word);
    ok(d.name, `${hex(r.word)} at ${hex(r.addr)} does not decode`);
    eq(d.name, r.fields.name, `name at ${hex(r.addr)}`);
  }
});

// ---------------------------------------------------------------------------
// Part 2: execution
// ---------------------------------------------------------------------------

function run(src, opts = {}) {
  const p = RV.assemble(src, opts);
  if (!p.ok) throw new Error('assembly failed: ' + p.errors.map((e) => `line ${e.line}: ${e.message}`).join('; '));
  const m = new RV.Machine(opts);
  m.load(p);
  const stop = m.run({ maxSteps: opts.maxSteps || 100000 });
  return { m, p, stop };
}
const EXIT = '\n    li a7, 10\n    ecall\n';
const reg = (m, name) => m.regs[RV.ABI_NAMES.indexOf(name)];

// The playground programs, taken straight from sim-playground.html.
const html = fs.readFileSync(path.join(ROOT, 'sim-playground.html'), 'utf8');
const unescapeAttr = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const widgets = [...html.matchAll(/<div class="rvsim"([^>]*)>\s*<script type="text\/plain">([\s\S]*?)<\/script>/g)].map((m) => {
  const attrs = {};
  for (const a of m[1].matchAll(/data-([\w-]+)='([^']*)'|data-([\w-]+)="([^"]*)"/g)) attrs[a[1] || a[3]] = unescapeAttr(a[2] !== undefined ? a[2] : a[4]);
  return { id: attrs.id, check: attrs.check ? JSON.parse(attrs.check) : null, src: m[2] };
});

test('the playground has the seven required programs', () => {
  const ids = widgets.map((w) => w.id).join(' ');
  for (const id of ['pg-add', 'pg-sum', 'pg-array', 'pg-leaf', 'pg-nonleaf', 'pg-nonleaf-broken', 'pg-fact', 'pg-hello']) ok(ids.includes(id), `missing ${id}`);
});

for (const w of widgets) {
  if (w.id === 'pg-nonleaf-broken') {
    test(`playground ${w.id}: never returns to _start (loops until the step cap)`, () => {
      const { m, stop } = run(w.src);
      eq(stop.kind, 'cap', 'stop kind');
      ok(/infinite loop/.test(stop.message), 'cap message mentions an infinite loop');
      eq(m.output, '', 'nothing printed');
      const slli = [...m.program.byAddr.values()].find((r) => RV.decode(r.word).name === 'slli');
      eq(reg(m, 'ra') >>> 0, slli.addr, 'ra points at the slli');
    });
    continue;
  }
  test(`playground ${w.id}: exits and passes its data-check`, () => {
    const { m, stop } = run(w.src);
    eq(stop.kind, 'exit', 'stop kind (' + stop.message + ')');
    ok(w.check, 'has a data-check');
    const r = RV.runCheck(m, w.check);
    ok(r.pass, r.problems.join('; '));
  });
}

test('factorial: the stack grows a tower of 6 fact frames, then empties', () => {
  const w = widgets.find((x) => x.id === 'pg-fact');
  const p = RV.assemble(w.src);
  const m = new RV.Machine(); m.load(p);
  let deepest = 0, lowestSp = m.regs[2] >>> 0, names = null;
  while (!m.halted) {
    m.step();
    if (m.frames.length > deepest) { deepest = m.frames.length; names = m.frames.map((f) => f.name); }
    lowestSp = Math.min(lowestSp, m.regs[2] >>> 0);
  }
  eq(deepest, 6, 'deepest call depth: fact(5) .. fact(0)');
  eq(names.join(','), 'fact,fact,fact,fact,fact,fact', 'frame names');
  eq(lowestSp, 0x80010000 - 6 * 16, 'lowest sp: six 16-byte frames');
  eq(m.frames.length, 0, 'all frames popped at the end');
  eq(m.output, '120\n', 'output');
  // A saved ra on the stack is recognised as a return address.
  ok(p.isReturnAddress(p.symbols._start + 12), 'the address after "call fact" in _start is a return address');
});

test('ecall 1 / 4 / 11 print; unknown ecall stops with an explanation', () => {
  const { m } = run(`.data\ns: .asciz "hi"\n.text\n_start:\n li a0, -42\n li a7, 1\n ecall\n li a0, 'x'\n li a7, 11\n ecall\n la a0, s\n li a7, 4\n ecall${EXIT}`);
  eq(m.output, '-42xhi', 'output');
  const bad = run('_start:\n li a7, 5\n ecall\n');
  eq(bad.stop.kind, 'error', 'stop kind');
  ok(/a7 = 5/.test(bad.stop.message) && /forget to set a7/.test(bad.stop.message), bad.stop.message);
});

test('ebreak halts the program and counts as finishing', () => {
  const { m, stop } = run('_start:\n li a0, 3\n ebreak\n li a0, 4\n');
  eq(stop.kind, 'ebreak', 'stop kind');
  eq(reg(m, 'a0'), 3, 'a0');
  ok(RV.runCheck(m, { regs: { a0: 3 } }).pass, 'check');
});

test('division by zero gives RISC-V\'s defined results (no trap)', () => {
  const { m } = run(`_start:\n li a0, 7\n li a1, 0\n div t0, a0, a1\n divu t1, a0, a1\n rem t2, a0, a1\n remu t3, a0, a1\n li a2, -7\n rem t4, a2, a1${EXIT}`);
  eq(reg(m, 't0'), -1, 'div x/0 = -1');
  eq(reg(m, 't1') >>> 0, 0xffffffff, 'divu x/0 = 2^32-1');
  eq(reg(m, 't2'), 7, 'rem x/0 = x');
  eq(reg(m, 't3'), 7, 'remu x/0 = x');
  eq(reg(m, 't4'), -7, 'rem -7/0 = -7');
});

test('signed overflow: -2^31 / -1, add wrap-around, and the mulh family', () => {
  const { m } = run(`_start:\n li a0, 0x80000000\n li a1, -1\n div t0, a0, a1\n rem t1, a0, a1\n li a2, 0x7fffffff\n addi t2, a2, 1\n` +
    ` mulh t3, a1, a1\n mulhu t4, a1, a1\n mulhsu t5, a1, a1\n mul t6, a2, a2\n li a3, -7\n li a4, 2\n div s0, a3, a4\n rem s1, a3, a4\n divu s2, a3, a4${EXIT}`);
  eq(reg(m, 't0'), -2147483648, 'div overflow = -2^31');
  eq(reg(m, 't1'), 0, 'rem overflow = 0');
  eq(reg(m, 't2'), -2147483648, '0x7fffffff + 1 wraps');
  eq(reg(m, 't3'), 0, 'mulh(-1,-1) = 0');
  eq(reg(m, 't4') >>> 0, 0xfffffffe, 'mulhu(2^32-1, 2^32-1)');
  eq(reg(m, 't5'), -1, 'mulhsu(-1, 2^32-1)');
  eq(reg(m, 't6'), 1, 'mul low half of 0x7fffffff^2');
  eq(reg(m, 's0'), -3, 'div rounds towards zero');
  eq(reg(m, 's1'), -1, 'rem has the sign of the dividend');
  eq(reg(m, 's2') >>> 0, 0x7ffffffc, 'divu treats -7 as 2^32-7');
});

test('lb/lh sign-extend, lbu/lhu zero-extend', () => {
  const { m } = run(`.data\nb: .byte 0x80, 0x7f\n.align 1\nh: .half 0x8001\n.text\n_start:\n la t0, b\n lb a0, 0(t0)\n lbu a1, 0(t0)\n lb a2, 1(t0)\n` +
    ` la t1, h\n lh a3, 0(t1)\n lhu a4, 0(t1)${EXIT}`);
  eq(reg(m, 'a0'), -128, 'lb 0x80');
  eq(reg(m, 'a1'), 128, 'lbu 0x80');
  eq(reg(m, 'a2'), 127, 'lb 0x7f');
  eq(reg(m, 'a3'), -32767, 'lh 0x8001');
  eq(reg(m, 'a4'), 32769, 'lhu 0x8001');
});

test('stores are little-endian and sb/sh only touch their bytes', () => {
  const { m, p } = run(`.data\nw: .word 0\n.text\n_start:\n la t0, w\n li a0, 0x11223344\n sw a0, 0(t0)\n li a1, 0xAB\n sb a1, 1(t0)\n li a2, 0xBEEF\n sh a2, 2(t0)\n lw a3, 0(t0)${EXIT}`);
  eq(reg(m, 'a3') >>> 0, 0xbeefab44, 'word after sb/sh');
  eq(m.mem[p.dataBase - m.ramBase], 0x44, 'lowest byte first');
});

test('x0 ignores writes', () => {
  const { m } = run(`_start:\n addi x0, x0, 5\n li zero, 7\n lui x0, 1\n la t0, _start\n lw x0, 0(t0)\n add a0, x0, x0${EXIT}`);
  eq(m.regs[0], 0, 'x0');
  eq(reg(m, 'a0'), 0, 'a0 = x0 + x0');
});

test('branches work in both directions, with negative and positive offsets', () => {
  const src = `_start:\n li a0, 0\n li t0, 3\nup:\n addi a0, a0, 10\n addi t0, t0, -1\n bnez t0, up\n beq a0, a0, down\n li a0, -1\ndown:\n addi a0, a0, 1${EXIT}`;
  const { m, p } = run(src);
  eq(reg(m, 'a0'), 31, 'a0 after loop and forward branch');
  const bnez = p.lines.find((L) => /bnez/.test(L.text)).instrs[0];
  const beq = p.lines.find((L) => /beq a0/.test(L.text)).instrs[0];
  eq(RV.decode(bnez.word).imm, -8, 'backward offset');
  eq(RV.decode(beq.word).imm, 8, 'forward offset');
  // And the slt family on signed vs unsigned.
  const s = run(`_start:\n li a0, -1\n li a1, 1\n slt t0, a0, a1\n sltu t1, a0, a1\n slti t2, a0, 0\n sltiu t3, a1, -1\n blt a0, a1, 1f\n li t4, 9\n1: bltu a0, a1, 2f\n li t5, 9\n2:${EXIT}`).m;
  eq([reg(s, 't0'), reg(s, 't1'), reg(s, 't2'), reg(s, 't3'), reg(s, 't4'), reg(s, 't5')].join(), '1,0,1,1,0,9', 'slt/sltu/slti/sltiu/blt/bltu');
});

test('shifts: sll/srl/sra use the low 5 bits; srai keeps the sign', () => {
  const { m } = run(`_start:\n li a0, -16\n li a1, 33\n sll t0, a0, a1\n srl t1, a0, a1\n sra t2, a0, a1\n srai t3, a0, 2\n srli t4, a0, 28\n xori t5, a0, -1\n ori t6, zero, 0x7f0\n andi s0, a0, 0xf0${EXIT}`);
  eq([reg(m, 't0'), reg(m, 't1') >>> 0, reg(m, 't2'), reg(m, 't3'), reg(m, 't4'), reg(m, 't5'), reg(m, 't6'), reg(m, 's0')].join(),
    [-32, 0x7ffffff8, -8, -4, 15, 15, 0x7f0, 0xf0].join(), 'shift results');
});

test('auipc, lui, la, jal/jalr link and return', () => {
  const { m, p } = run(`_start:\n auipc a0, 0\n lui a1, 0x80000\n la a2, f\n jalr ra, 0(a2)\n mv a3, a0\n j end\nf:\n li a0, 77\n ret\nend:${EXIT}`);
  eq(reg(m, 'a1') >>> 0, 0x80000000, 'lui');
  eq(reg(m, 'a2') >>> 0, p.symbols.f, 'la');
  eq(reg(m, 'a3'), 77, 'returned value');
  eq(reg(m, 'ra') >>> 0, 0x80000000 + 16 + 4, 'ra = after the jalr');
});

test('stops: load from a null-ish pointer is explained', () => {
  const { stop } = run('_start:\n li a0, 0\n lw a1, 4(a0)\n');
  eq(stop.kind, 'error', 'kind');
  ok(/^lw from 0x00000004: no memory there/.test(stop.message) && /null-ish pointer/.test(stop.message), stop.message);
});

test('stops: misaligned word access is explained', () => {
  const { stop } = run('_start:\n la a0, _start\n lw a1, 2(a0)\n');
  ok(/misaligned/.test(stop.message) && /multiple of 4/.test(stop.message), stop.message);
});

test('stops: running off the end of the code is explained', () => {
  const { m, stop } = run('_start:\n li a0, 1\n');
  ok(/ran off the end/.test(stop.message), stop.message);
  eq(m.pc >>> 0, 0x80000004, 'pc stays at the bad address');
});

test('stops: ret with ra = 0, jumping into .data, and an illegal word', () => {
  ok(/ret while ra = 0/.test(run('_start:\n ret\n').stop.message), 'ret to 0');
  ok(/inside \.data/.test(run('.data\nd: .word 0\n.text\n_start:\n la t0, d\n jr t0\n').stop.message), 'jump into data');
  const ill = run('_start:\n j 1f\n .word 0xffffffff\n1: la t0, _start\n jalr zero, 4(t0)\n').stop;
  ok(/not an RV32IM instruction/.test(ill.message), ill.message);
  ok(/0x00000000 is not|all-zeros/.test(RV.decode(0).why), 'zero word explained');
});

test('stops: an endless loop hits the step cap with a clear message', () => {
  const { stop, m } = run('_start:\n j _start\n', { maxSteps: 5000 });
  eq(stop.kind, 'cap', 'kind');
  ok(/5,000 steps/.test(stop.message), stop.message);
  ok(!m.halted, 'a cap pauses; it does not halt');
});

test('run stops at a breakpoint address', () => {
  const p = RV.assemble('_start:\n li a0, 1\n li a0, 2\nhere:\n li a0, 3' + EXIT);
  const m = new RV.Machine(); m.load(p);
  const r = m.run({ breakpoints: new Set([p.symbols.here]) });
  eq(r.kind, 'breakpoint', 'kind');
  eq(reg(m, 'a0'), 2, 'a0 before the breakpoint line runs');
});

test('step back restores registers, memory, output and frames exactly', () => {
  const w = widgets.find((x) => x.id === 'pg-fact');
  const p = RV.assemble(w.src);
  const m = new RV.Machine(); m.load(p);
  const snaps = [];
  while (!m.halted) {
    snaps.push({ regs: Array.from(m.regs).join(), mem: Buffer.from(m.mem).toString('base64'), out: m.output, pc: m.pc, frames: m.frames.length, steps: m.steps });
    m.step();
  }
  ok(snaps.length > 50, 'enough steps');
  for (let i = snaps.length - 1; i >= 0; i--) {
    ok(m.back(), 'back() succeeded');
    const s = snaps[i];
    eq(Array.from(m.regs).join(), s.regs, `regs at step ${i}`);
    eq(m.pc, s.pc, `pc at step ${i}`);
    eq(m.output, s.out, `output at step ${i}`);
    eq(m.frames.length, s.frames, `frames at step ${i}`);
    eq(m.steps, s.steps, `step count at step ${i}`);
    if (i % 10 === 0) eq(Buffer.from(m.mem).toString('base64'), s.mem, `memory at step ${i}`);
  }
  ok(!m.back(), 'no history before the first step');
});

test('the history keeps at least 10,000 steps', () => {
  const { m } = run('_start:\n j _start\n', { maxSteps: 30000 });
  ok(m.history.length >= 10000, `history length ${m.history.length}`);
  for (let i = 0; i < 10000; i++) ok(m.back(), `back ${i}`);
});

test('layout is configurable: memory size, RAM base, data base', () => {
  const { m, p } = run(`.data\nx: .word 5\n.text\n_start:\n la t0, x\n lw a0, 0(t0)${EXIT}`, { memSize: 8192, ramBase: 0x10000, dataBase: 0x11800 });
  eq(p.dataBase, 0x11800, 'data base');
  eq(m.regs[2] >>> 0, 0x12000, 'sp = top of RAM');
  eq(reg(m, 'a0'), 5, 'loaded');
});

test('runCheck accepts signed or unsigned values and labels as mem keys', () => {
  const { m } = run(`.data\nv: .word -1, 2\n.text\n_start:\n li a0, -1${EXIT}`);
  ok(RV.runCheck(m, { regs: { a0: -1 } }).pass, 'signed');
  ok(RV.runCheck(m, { regs: { a0: 4294967295 } }).pass, 'unsigned');
  ok(RV.runCheck(m, { mem: { v: [-1, 2] } }).pass, 'label key');
  ok(RV.runCheck(m, { mem: { '0x80001000': [4294967295, 2] } }).pass, 'address key');
  const bad = RV.runCheck(m, { regs: { a0: 5 }, output: 'x' });
  eq(bad.problems.length, 2, 'two problems reported');
  ok(/a0 is -1/.test(bad.problems[0]), bad.problems[0]);
});

// Assembler error messages: line numbers, and an explanation.
function errorsOf(src) { const p = RV.assemble(src); ok(!p.ok, 'expected errors'); return p.errors; }
test('error: wrong operand count names the operands', () => {
  const e = errorsOf('_start:\n nop\n nop\n addi a0, a1\n');
  eq(e[0].line, 4, 'line');
  eq(e[0].message, "'addi' needs 3 operands: rd, rs1, imm (you gave 2)", 'message');
});
test('error: immediate too big says the range and why', () => {
  const e = errorsOf('addi a0, a0, 5000\n');
  ok(e[0].message.startsWith('immediate 5000 does not fit in 12 signed bits (-2048..2047)'), e[0].message);
  ok(/li t0, 5000/.test(e[0].message), 'suggests li');
});
test('error: unknown register, number where a register goes, unknown mnemonic, undefined label', () => {
  const e = errorsOf('add a0, a9, a1\nadd a0, a0, 5\nlwi a0, 0(sp)\nj lop\nloop:\nslli a0, a0, 32\nlui a0, 0x100000\nli a0, msg\n.data\nmsg: .word 0\nadd a0, a0, a0\n');
  const byLine = Object.fromEntries(e.map((x) => [x.line, x.message]));
  ok(/'a9' is not a register/.test(byLine[1]), byLine[1]);
  ok(/'addi'/.test(byLine[2]), byLine[2]);
  ok(/Did you mean 'lw'/.test(byLine[3]), byLine[3]);
  ok(/Did you mean 'loop'/.test(byLine[4]), byLine[4]);
  ok(/0 to 31/.test(byLine[6]), byLine[6]);
  ok(/20-bit/.test(byLine[7]), byLine[7]);
  ok(/use la a0, msg/.test(byLine[8]), byLine[8]);
  ok(/belong in .text/.test(byLine[11]), byLine[11]);
});
test('error: branch out of range suggests a jump', () => {
  const e = errorsOf('_start:\n beq a0, a1, far\n .space 5000\nfar:\n nop\n');
  ok(/-4096\.\.\+4094/.test(e[0].message) && /j reaches/.test(e[0].message), e[0].message);
});
test('error: duplicate label, missing local label, leading-zero number', () => {
  const e = errorsOf('a:\na:\n j 1b\n li a0, 010\n');
  ok(/already defined on line 1/.test(e[0].message), e[0].message);
  ok(/there isn't one/.test(e[1].message), e[1].message);
  ok(/octal/.test(e[2].message), e[2].message);
});

test('comments (# and //), char literals with # inside, and .equ', () => {
  const { m } = run(`.equ N, 6 // six\n_start: # entry\n li a0, '#' # hash\n li a1, N // comment\n addi a1, a1, N*2${EXIT}`);
  eq(reg(m, 'a0'), 35, "'#'");
  eq(reg(m, 'a1'), 18, 'N + N*2');
});

test('entry point: _start, else main, else the first instruction', () => {
  eq(RV.assemble('f: nop\nmain: nop\n').entry, 0x80000004, 'main');
  eq(RV.assemble('f: nop\nmain: nop\n_start: nop\n').entry, 0x80000008, '_start');
  eq(RV.assemble('nop\n').entry, 0x80000000, 'first');
});

test('syntax highlighting keeps the text exactly', () => {
  for (const line of CORPUS.split('\n').concat(["1: li a0, '#' // x", 'msg: .asciz "a#b" # c'])) {
    const text = RV.highlightLine(line).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    eq(text, line, 'highlighted text');
  }
});

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
console.log('all good');
