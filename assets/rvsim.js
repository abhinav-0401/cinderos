/*
 * rvsim.js: a small RV32IM assembler, simulator and teaching widget for CinderOS.
 *
 * Plain browser JavaScript, no dependencies, no build step. It also loads in Node
 * (tools/test_rvsim.mjs uses it), in which case nothing touches the DOM.
 *
 * The file has five parts, in the order a program travels through them:
 *
 *   1. Registers      names, numbers and calling-convention roles
 *   2. Assembler      source text -> 32-bit instruction words + data bytes
 *   3. Decoder        32-bit word -> fields (and back to readable text)
 *   4. Machine        fetch / decode / execute, with undo history
 *   5. Widget         the editor, listing, registers, stack, memory and output panels
 *
 * Memory layout (the default; each widget can change it):
 *
 *   0x80000000  .text   your code. QEMU's `virt` machine starts running here,
 *                       so the playground does too.
 *   0x80001000  .data   your variables (or the next 4 KiB boundary after the code,
 *                       if the code is bigger than 4 KiB).
 *        ...            free
 *   0x8000fffc          the highest word of RAM: the first thing a function pushes
 *   0x80010000  sp      starts here: one past the end of 64 KiB of RAM. The stack
 *                       grows DOWN from here, towards the data.
 *
 * The pretend operating system (ecall), for the playground only:
 *
 *   a7 = 1   print a0 as a signed decimal integer
 *   a7 = 4   print the NUL-terminated string whose address is in a0
 *   a7 = 11  print the low byte of a0 as a character
 *   a7 = 10  exit
 *
 * Markup contract (lessons rely on this; see mount() at the bottom):
 *
 *   <div class="rvsim" data-id="ch1-sum"
 *        data-check='{"regs":{"a0":55},"output":"55\n","mem":{"0x80001000":[1,2,3]}}'
 *        data-show="regs,stack,memory,output" data-mem="65536">
 *     <script type="text/plain"> ...assembly... </script>
 *   </div>
 *
 *   Optional extras: data-ram-base="0x80000000" (where RAM and the code start),
 *   data-data-base="0x80002000" (where .data goes), data-max-steps="100000",
 *   data-uart (a pretend 16550 at 0x10000000: a byte stored there is printed, offset 5 always
 *   reads "ready"; and a jump to itself ends the run, as the kernel's hang loop does).
 */
(function (root) {
'use strict';

// ===========================================================================
// 1. Registers
// ===========================================================================

// The ABI ("application binary interface") names, by register number.
const ABI_NAMES = [
  'zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2',
  's0', 's1', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5',
  'a6', 'a7', 's2', 's3', 's4', 's5', 's6', 's7',
  's8', 's9', 's10', 's11', 't3', 't4', 't5', 't6',
];

// Every spelling the assembler accepts, mapped to a register number.
const REG_NUM = Object.create(null);
ABI_NAMES.forEach((name, i) => { REG_NUM[name] = i; REG_NUM['x' + i] = i; });
REG_NUM.fp = 8; // s0 doubles as the frame pointer

// What each register is for, in the standard RISC-V calling convention.
// "Caller-saved": any call may destroy it; if you need it afterwards, save it before calling.
// "Callee-saved": a function that changes it must put the old value back before returning.
function regRole(i) {
  if (i === 0) return 'zero (x0): always reads as 0. Writes to it are thrown away.';
  if (i === 1) return 'ra (x1): return address. call (jal/jalr ra) puts the address after the call here; ret jumps to it. Caller-saved: a function that makes calls of its own must save ra first.';
  if (i === 2) return 'sp (x2): stack pointer. Points at the lowest byte of the stack in use. Callee-saved: every function must leave sp exactly as it found it.';
  if (i === 3) return 'gp (x3): global pointer. Not used in this playground.';
  if (i === 4) return 'tp (x4): thread pointer. Not used in this playground.';
  if (i === 8) return 's0 / fp (x8): saved register 0, also the frame pointer. Callee-saved: if a function uses it, it must save and restore it.';
  if (i === 9 || (i >= 18 && i <= 27)) return ABI_NAMES[i] + ' (x' + i + '): saved register. Callee-saved: a function that uses it must save it first and restore it before returning, so it survives calls.';
  if (i === 10 || i === 11) return ABI_NAMES[i] + ' (x' + i + '): function argument ' + (i - 10) + ' and return value. Caller-saved. (The pretend OS reads a0 too.)';
  if (i >= 12 && i <= 17) return ABI_NAMES[i] + ' (x' + i + '): function argument ' + (i - 10) + '. Caller-saved.' + (i === 17 ? ' The pretend OS reads the service number from a7.' : '');
  return ABI_NAMES[i] + ' (x' + i + '): temporary. Caller-saved: any call may overwrite it.';
}

// A short category used to colour register names.
function regKind(i) {
  if (i <= 4) return 'special';
  if ((i >= 5 && i <= 7) || i >= 28) return 'temp';
  if (i === 8 || i === 9 || (i >= 18 && i <= 27)) return 'saved';
  return 'arg';
}

const hex32 = (v) => '0x' + (v >>> 0).toString(16).padStart(8, '0');
const hex8 = (v) => (v & 0xff).toString(16).padStart(2, '0');

// ===========================================================================
// 2. Assembler
// ===========================================================================

class AsmError extends Error {}

// The real instructions. fmt says how the 32 bits are laid out:
//   R  register-register      I  register-immediate     SH shift by a constant
//   L  load (I layout)        S  store                  B  branch
//   U  upper immediate        J  jump-and-link          JR jalr (I layout)
//   SYS ecall / ebreak
const INSTR = Object.create(null);
function defR(name, f3, f7) { INSTR[name] = { fmt: 'R', op: 0x33, f3, f7 }; }
function defI(fmt, op, name, f3, f7) { INSTR[name] = { fmt, op, f3, f7: f7 || 0 }; }
defR('add', 0, 0); defR('sub', 0, 0x20); defR('sll', 1, 0); defR('slt', 2, 0);
defR('sltu', 3, 0); defR('xor', 4, 0); defR('srl', 5, 0); defR('sra', 5, 0x20);
defR('or', 6, 0); defR('and', 7, 0);
// The M extension: same opcode as add/sub, told apart by funct7 = 1.
defR('mul', 0, 1); defR('mulh', 1, 1); defR('mulhsu', 2, 1); defR('mulhu', 3, 1);
defR('div', 4, 1); defR('divu', 5, 1); defR('rem', 6, 1); defR('remu', 7, 1);
defI('I', 0x13, 'addi', 0); defI('I', 0x13, 'slti', 2); defI('I', 0x13, 'sltiu', 3);
defI('I', 0x13, 'xori', 4); defI('I', 0x13, 'ori', 6); defI('I', 0x13, 'andi', 7);
defI('SH', 0x13, 'slli', 1, 0); defI('SH', 0x13, 'srli', 5, 0); defI('SH', 0x13, 'srai', 5, 0x20);
defI('L', 0x03, 'lb', 0); defI('L', 0x03, 'lh', 1); defI('L', 0x03, 'lw', 2);
defI('L', 0x03, 'lbu', 4); defI('L', 0x03, 'lhu', 5);
defI('S', 0x23, 'sb', 0); defI('S', 0x23, 'sh', 1); defI('S', 0x23, 'sw', 2);
defI('B', 0x63, 'beq', 0); defI('B', 0x63, 'bne', 1); defI('B', 0x63, 'blt', 4);
defI('B', 0x63, 'bge', 5); defI('B', 0x63, 'bltu', 6); defI('B', 0x63, 'bgeu', 7);
INSTR.lui = { fmt: 'U', op: 0x37 };
INSTR.auipc = { fmt: 'U', op: 0x17 };
INSTR.jal = { fmt: 'J', op: 0x6f };
INSTR.jalr = { fmt: 'JR', op: 0x67, f3: 0 };
INSTR.ecall = { fmt: 'SYS', word: 0x00000073 };
INSTR.ebreak = { fmt: 'SYS', word: 0x00100073 };

// Operand shapes, for error messages.
const SIG = {
  R: 'rd, rs1, rs2', I: 'rd, rs1, imm', SH: 'rd, rs1, shamt', L: 'rd, offset(rs1)',
  S: 'rs2, offset(rs1)', B: 'rs1, rs2, label', U: 'rd, imm20', J: 'rd, label', SYS: '',
};

// Pseudo-instructions: shorthand the assembler rewrites into real instructions.
// sig is the operand shape; expands is a human description (the listing shows
// the actual expansion of every use).
const PSEUDO = {
  nop:  { sig: '',               expands: 'addi zero, zero, 0' },
  li:   { sig: 'rd, imm',        expands: 'addi rd, zero, imm  (if imm fits in 12 bits), otherwise lui rd, %hi(imm) + addi rd, rd, %lo(imm); like LLVM, a small number shifted left becomes addi + slli (li a0, 2048 = addi a0, zero, 1; slli a0, a0, 11)' },
  la:   { sig: 'rd, symbol',     expands: 'auipc rd, %pcrel_hi(symbol); addi rd, rd, %pcrel_lo(symbol)' },
  lla:  { sig: 'rd, symbol',     expands: 'auipc rd, %pcrel_hi(symbol); addi rd, rd, %pcrel_lo(symbol)' },
  mv:   { sig: 'rd, rs',         expands: 'addi rd, rs, 0' },
  not:  { sig: 'rd, rs',         expands: 'xori rd, rs, -1' },
  neg:  { sig: 'rd, rs',         expands: 'sub rd, zero, rs' },
  seqz: { sig: 'rd, rs',         expands: 'sltiu rd, rs, 1' },
  snez: { sig: 'rd, rs',         expands: 'sltu rd, zero, rs' },
  sltz: { sig: 'rd, rs',         expands: 'slt rd, rs, zero' },
  sgtz: { sig: 'rd, rs',         expands: 'slt rd, zero, rs' },
  j:    { sig: 'label',          expands: 'jal zero, label' },
  jr:   { sig: 'rs',             expands: 'jalr zero, 0(rs)' },
  ret:  { sig: '',               expands: 'jalr zero, 0(ra)' },
  call: { sig: 'symbol',         expands: 'auipc ra, %pcrel_hi(symbol); jalr ra, %pcrel_lo(symbol)(ra)' },
  tail: { sig: 'symbol',         expands: 'auipc t1, %pcrel_hi(symbol); jalr zero, %pcrel_lo(symbol)(t1)' },
  beqz: { sig: 'rs, label',      expands: 'beq rs, zero, label' },
  bnez: { sig: 'rs, label',      expands: 'bne rs, zero, label' },
  blez: { sig: 'rs, label',      expands: 'bge zero, rs, label' },
  bgez: { sig: 'rs, label',      expands: 'bge rs, zero, label' },
  bltz: { sig: 'rs, label',      expands: 'blt rs, zero, label' },
  bgtz: { sig: 'rs, label',      expands: 'blt zero, rs, label' },
  bgt:  { sig: 'rs, rt, label',  expands: 'blt rt, rs, label  (operands swapped)' },
  ble:  { sig: 'rs, rt, label',  expands: 'bge rt, rs, label  (operands swapped)' },
  bgtu: { sig: 'rs, rt, label',  expands: 'bltu rt, rs, label  (operands swapped)' },
  bleu: { sig: 'rs, rt, label',  expands: 'bgeu rt, rs, label  (operands swapped)' },
};

// Split a 32-bit pc-relative offset into the two halves auipc and addi/jalr/lw use.
// The low half is SIGN-extended by the CPU, so if bit 11 is set the low half is
// negative and the high half must be one bigger to make up for it: hence the +0x800.
const hi20 = (v) => ((v + 0x800) >> 12) & 0xfffff;
const lo12 = (v) => (v << 20) >> 20;

// --- Text helpers ----------------------------------------------------------

// Remove a # or // comment, but not a '#' inside a string or character literal.
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '#') return line.slice(0, i);
    if (c === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

// Split "a0, 4(sp)" into ["a0", "4(sp)"]: commas inside brackets or quotes don't count.
function splitOperands(s) {
  const out = [];
  let depth = 0, cur = '', quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      cur += c;
      if (c === '\\' && i + 1 < s.length) { cur += s[++i]; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim() !== '' || out.length) out.push(cur.trim());
  return out;
}

// Read one backslash escape. s[i] is the character after the backslash.
// Returns [byte value, index after the escape].
function readEscape(s, i) {
  const c = s[i];
  if (c === undefined) throw new AsmError('a backslash at the end of a string escapes nothing');
  if (c === 'x') {
    const m = /^[0-9a-fA-F]{1,2}/.exec(s.slice(i + 1));
    if (!m) throw new AsmError("'\\x' must be followed by hex digits, like '\\x41'");
    return [parseInt(m[0], 16), i + 1 + m[0].length];
  }
  if (c >= '0' && c <= '7') {
    const m = /^[0-7]{1,3}/.exec(s.slice(i));
    return [parseInt(m[0], 8) & 0xff, i + m[0].length];
  }
  const simple = { n: 10, t: 9, r: 13, '\\': 92, '"': 34, "'": 39, a: 7, b: 8, f: 12, v: 11, e: 27 };
  if (c in simple) return [simple[c], i + 1];
  throw new AsmError(`unknown escape '\\${c}' (known: \\n \\t \\r \\0 \\\\ \\" \\' \\xHH)`);
}

// Parse one "..." string literal into bytes.
function parseString(s) {
  s = s.trim();
  if (s[0] !== '"') throw new AsmError(`expected a string in double quotes, got '${s}'`);
  const bytes = [];
  let i = 1;
  for (;;) {
    if (i >= s.length) throw new AsmError('this string has no closing "');
    const c = s[i];
    if (c === '"') break;
    if (c === '\\') { const [b, j] = readEscape(s, i + 1); bytes.push(b); i = j; continue; }
    const code = s.charCodeAt(i);
    if (code > 255) throw new AsmError(`'${c}' is not a single byte; strings here are plain ASCII`);
    bytes.push(code);
    i++;
  }
  if (s.slice(i + 1).trim() !== '') throw new AsmError(`unexpected text after the string: '${s.slice(i + 1).trim()}'`);
  return bytes;
}

// --- Expressions -------------------------------------------------------------
// Immediates may be expressions: 42, -7, 0x2A, 0b101, 'A', label, label+4,
// %hi(label), %lo(label), (1 << 4) | 3 ...

function tokenizeExpr(s) {
  const toks = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    const rest = s.slice(i);
    let m;
    if ((m = /^%(hi|lo)\s*(?=\()/.exec(rest))) { toks.push({ t: 'fn', v: m[1] }); i += m[0].length; continue; }
    if (/^%[A-Za-z_]/.test(rest)) {
      throw new AsmError(`'${/^%\w+/.exec(rest)[0]}' is not supported here; this assembler knows %hi(...) and %lo(...)`);
    }
    if (c === "'") {
      let code, j;
      if (s[i + 1] === '\\') [code, j] = readEscape(s, i + 2);
      else if (i + 1 < s.length) { code = s.charCodeAt(i + 1); j = i + 2; }
      if (code === undefined || s[j] !== "'") throw new AsmError("a character literal looks like 'A' or '\\n' (one character between single quotes)");
      toks.push({ t: 'num', v: code });
      i = j + 1;
      continue;
    }
    if ((m = /^0[xX][0-9a-fA-F]+(?![\w.$])/.exec(rest))) toks.push({ t: 'num', v: parseInt(m[0], 16) });
    else if ((m = /^0[bB][01]+(?![\w.$])/.exec(rest))) toks.push({ t: 'num', v: parseInt(m[0].slice(2), 2) });
    else if ((m = /^(\d+)([bf])(?![\w.$])/.exec(rest))) toks.push({ t: 'local', n: m[1], dir: m[2], text: m[0] });
    else if ((m = /^\d+(?![\w.$])/.exec(rest))) {
      if (m[0].length > 1 && m[0][0] === '0') {
        throw new AsmError(`'${m[0]}': a number with a leading 0 means octal (base 8) to real assemblers, so ${m[0]} would be ${parseInt(m[0], 8)}. Write it without the leading zero, or in hex (0x...)`);
      }
      toks.push({ t: 'num', v: parseInt(m[0], 10) });
    }
    else if (/^\d/.test(rest)) {
      throw new AsmError(`'${/^[\w.$]+/.exec(rest)[0]}' is not a number. Numbers look like 42, -7, 0x2A, 0b101010 or 'A'`);
    }
    else if ((m = /^[A-Za-z_.$][\w.$]*/.exec(rest))) toks.push({ t: 'id', v: m[0] });
    else if ((m = /^(<<|>>|[-+*/%&|^~()])/.exec(rest))) toks.push({ t: 'op', v: m[0] });
    else throw new AsmError(`unexpected character '${c}' in '${s.trim()}'`);
    i += m[0].length;
  }
  return toks;
}

// Evaluate an expression. scope.lookup(name) gives {value, label} or undefined;
// scope.local(n, dir) resolves 1b / 1f. Returns {value, usedLabel}.
function evalExpr(src, scope) {
  const toks = tokenizeExpr(src);
  if (!toks.length) throw new AsmError('an operand is missing (nothing between the commas?)');
  let p = 0, usedLabel = false;
  const isOp = (v) => p < toks.length && toks[p].t === 'op' && toks[p].v === v;
  const expect = (v) => { if (!isOp(v)) throw new AsmError(`expected '${v}' in '${src.trim()}'`); p++; };

  function primary() {
    const t = toks[p++];
    if (!t) throw new AsmError(`the expression '${src.trim()}' ends too early`);
    if (t.t === 'num') return t.v;
    if (t.t === 'op' && t.v === '(') { const v = binary(0); expect(')'); return v; }
    if (t.t === 'op' && t.v === '-') return -primary();
    if (t.t === 'op' && t.v === '+') return primary();
    if (t.t === 'op' && t.v === '~') return ~primary();
    if (t.t === 'fn') {
      expect('(');
      const v = binary(0);
      expect(')');
      // %hi: the upper 20 bits, rounded so that adding the sign-extended %lo gives v back.
      return t.v === 'hi' ? hi20(v) : lo12(v);
    }
    if (t.t === 'id') {
      const r = scope.lookup(t.v);
      if (r === undefined) {
        if (!scope.strict) { usedLabel = true; return 0; }
        const near = scope.suggest ? scope.suggest(t.v) : null;
        throw new AsmError(`'${t.v}' is not defined. A label is defined by writing '${t.v}:' at the start of a line` +
          (near ? `. Did you mean '${near}'?` : ''));
      }
      if (r.label) usedLabel = true;
      return r.value;
    }
    if (t.t === 'local') { usedLabel = true; return scope.local(t.n, t.dir, t.text); }
    throw new AsmError(`unexpected '${t.v}' in '${src.trim()}'`);
  }
  // Precedence climbing: higher number binds tighter.
  const PREC = { '|': 1, '^': 2, '&': 3, '<<': 4, '>>': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };
  function binary(minPrec) {
    let left = primary();
    for (;;) {
      const t = toks[p];
      if (!t || t.t !== 'op' || !(t.v in PREC) || PREC[t.v] <= minPrec) return left;
      p++;
      const right = binary(PREC[t.v]);
      switch (t.v) {
        case '+': left = left + right; break;
        case '-': left = left - right; break;
        case '*': left = left * right; break;
        case '/': if (right === 0) throw new AsmError('division by zero in an expression'); left = Math.trunc(left / right); break;
        case '%': if (right === 0) throw new AsmError('division by zero in an expression'); left = left % right; break;
        case '<<': left = left << right; break;
        case '>>': left = left >> right; break;
        case '&': left = left & right; break;
        case '|': left = left | right; break;
        case '^': left = left ^ right; break;
      }
    }
  }
  const value = binary(0);
  if (p < toks.length) throw new AsmError(`unexpected '${toks[p].v || toks[p].text}' in '${src.trim()}'`);
  return { value, usedLabel };
}

// Edit distance, for "did you mean" suggestions.
function editDistance(a, b) {
  const d = [];
  for (let i = 0; i <= a.length; i++) d[i] = [i];
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}
function closest(word, candidates) {
  let best = null, bestD = 3;
  for (const c of candidates) {
    const dd = editDistance(word.toLowerCase(), c.toLowerCase());
    if (dd < bestD && dd < Math.max(2, c.length)) { best = c; bestD = dd; }
  }
  return best;
}

// --- Operands ---------------------------------------------------------------

function parseReg(tok, role, mn) {
  const t = (tok || '').trim();
  const lower = t.toLowerCase();
  if (lower in REG_NUM) return REG_NUM[lower];
  if (!t) throw new AsmError(`${role} is missing`);
  if (/^x\d+$/.test(lower)) throw new AsmError(`'${t}' is not a register: RISC-V has 32 registers, x0 to x31`);
  if (/^[-+~(]?\s*(\d|'|%)/.test(t)) {
    let msg = `${role} must be a register, but '${t}' is a number`;
    if (mn && INSTR[mn + 'i'] && role === 'rs2') msg += `. To use a constant, the immediate form is '${mn}i'`;
    else if (mn === 'sub' && role === 'rs2') msg += `. There is no 'subi': add a negative number instead, e.g. addi rd, rs1, -${t}`;
    throw new AsmError(msg);
  }
  const near = closest(lower, Object.keys(REG_NUM));
  throw new AsmError(`'${t}' is not a register. Registers are x0 to x31, or their ABI names: zero, ra, sp, gp, tp, t0-t6, s0-s11 (s0 is also fp) and a0-a7` +
    (near ? `. Did you mean '${near}'?` : ''));
}

// "8(sp)" -> {off: "8", reg: "sp"}; "(a0)" -> {off: "", reg: "a0"}; else null.
function parseMemOperand(s) {
  const m = /^(.*)\(\s*([A-Za-z][A-Za-z0-9]*)\s*\)$/.exec(s.trim());
  if (!m || /%(hi|lo)\s*$/.test(m[1])) return null;
  return { off: m[1].trim(), reg: m[2] };
}

const looksLikeSymbol = (s) => /^[A-Za-z_.$][\w.$]*\s*([+-].*)?$/.test(s.trim()) && !(s.trim().toLowerCase() in REG_NUM);

// --- Expansion: one source statement -> a list of real instructions ----------
//
// Each real instruction is described by its fields: {name, rd, rs1, rs2, imm}.
// c is the context: c.pc (address of this statement), c.reg(), c.imm(),
// c.constant() (a number, never a label) and c.target() (an address).
function expand(mn, ops, c) {
  const n = ops.length;
  const need = (k, sig) => {
    if (n === k) return;
    if (k === 0) throw new AsmError(`'${mn}' takes no operands (you gave ${n})`);
    throw new AsmError(`'${mn}' needs ${k} operand${k > 1 ? 's' : ''}: ${sig} (you gave ${n})`);
  };
  const R = (i, role) => c.reg(ops[i], role, mn);
  const real = (f) => ({ items: [f], pseudo: false });
  const pseudo = (...items) => ({ items, pseudo: true });
  const branchTo = (name, rs1, rs2, label) => ({ name, rs1, rs2, imm: c.target(label) - c.pc, target: label });

  const def = INSTR[mn];
  if (def) {
    switch (def.fmt) {
      case 'R':
        need(3, SIG.R);
        return real({ name: mn, rd: R(0, 'rd'), rs1: R(1, 'rs1'), rs2: R(2, 'rs2') });
      case 'I':
      case 'SH':
        need(3, SIG[def.fmt]);
        return real({ name: mn, rd: R(0, 'rd'), rs1: R(1, 'rs1'), imm: c.imm(ops[2]) });
      case 'L':
      case 'S': {
        if (def.fmt === 'S' && n === 3 && looksLikeSymbol(ops[1])) {
          // sw rs2, symbol, rt: rt is a scratch register that receives the address.
          const rs2 = R(0, 'rs2'), rt = R(2, 'temporary register');
          const off = c.target(ops[1]) - c.pc;
          return pseudo({ name: 'auipc', rd: rt, imm: hi20(off) }, { name: mn, rs2, rs1: rt, imm: lo12(off) });
        }
        need(2, SIG[def.fmt]);
        const m = parseMemOperand(ops[1]);
        if (!m) {
          if (def.fmt === 'L' && looksLikeSymbol(ops[1])) {
            // lw rd, symbol: load from a label, using rd itself to hold the address.
            const rd = R(0, 'rd');
            const off = c.target(ops[1]) - c.pc;
            return pseudo({ name: 'auipc', rd, imm: hi20(off) }, { name: mn, rd, rs1: rd, imm: lo12(off) });
          }
          throw new AsmError(`'${mn}' needs the address written as offset(register), e.g. ${mn} ${ops[0]}, 0(sp) or ${mn} ${ops[0]}, 8(a0)` +
            (def.fmt === 'S' && looksLikeSymbol(ops[1]) ? `. To store straight to a label, name a scratch register for the address: ${mn} ${ops[0]}, ${ops[1]}, t0` : ''));
        }
        const base = c.reg(m.reg, 'the base register (inside the brackets)', mn);
        const imm = m.off === '' ? 0 : c.imm(m.off);
        if (def.fmt === 'L') return real({ name: mn, rd: R(0, 'rd'), rs1: base, imm });
        return real({ name: mn, rs2: R(0, 'rs2'), rs1: base, imm });
      }
      case 'B':
        need(3, SIG.B);
        return real(branchTo(mn, R(0, 'rs1'), R(1, 'rs2'), ops[2]));
      case 'U':
        need(2, SIG.U);
        return real({ name: mn, rd: R(0, 'rd'), imm: c.imm(ops[1]) });
      case 'J':
        if (n === 1) return pseudo({ name: 'jal', rd: 1, imm: c.target(ops[0]) - c.pc, target: ops[0] });
        need(2, 'rd, label  (or just: label, which means rd = ra)');
        return real({ name: 'jal', rd: R(0, 'rd'), imm: c.target(ops[1]) - c.pc, target: ops[1] });
      case 'JR': {
        if (n === 1) {
          const m = parseMemOperand(ops[0]);
          if (m) return pseudo({ name: 'jalr', rd: 1, rs1: c.reg(m.reg, 'rs1', mn), imm: m.off === '' ? 0 : c.imm(m.off) });
          return pseudo({ name: 'jalr', rd: 1, rs1: R(0, 'rs1'), imm: 0 });
        }
        if (n === 2) {
          const m = parseMemOperand(ops[1]);
          if (m) return real({ name: 'jalr', rd: R(0, 'rd'), rs1: c.reg(m.reg, 'rs1', mn), imm: m.off === '' ? 0 : c.imm(m.off) });
          return real({ name: 'jalr', rd: R(0, 'rd'), rs1: R(1, 'rs1'), imm: 0 });
        }
        need(3, 'rd, rs1, imm  (or rd, imm(rs1))');
        return real({ name: 'jalr', rd: R(0, 'rd'), rs1: R(1, 'rs1'), imm: c.imm(ops[2]) });
      }
      case 'SYS':
        need(0, '');
        return real({ name: mn });
    }
  }

  const P = PSEUDO[mn];
  if (P) {
    const k = P.sig === '' ? 0 : P.sig.split(',').length;
    need(k, P.sig);
  }
  switch (mn) {
    case 'nop': return pseudo({ name: 'addi', rd: 0, rs1: 0, imm: 0 });
    case 'li': {
      const rd = R(0, 'rd');
      let v = c.constant(ops[1]);
      if (v < -0x80000000 || v > 0xffffffff) throw new AsmError(`${v} does not fit in a 32-bit register (it must be between -2147483648 and 4294967295)`);
      v |= 0;
      if (v >= -2048 && v <= 2047) return pseudo({ name: 'addi', rd, rs1: 0, imm: v });
      const lo = lo12(v);
      // LLVM's choice (RISCVMatInt): if lui + addi would be needed, but the value is a
      // small number (-32..31) shifted left, it uses addi + slli instead: same length,
      // and both halves have 2-byte compressed forms. 2048 -> addi 1; slli 11.
      if (lo !== 0 && (v & 1) === 0) {
        let tz = 0;
        while (((v >>> tz) & 1) === 0) tz++;
        const small = v >> tz;
        if (small >= -32 && small <= 31) return pseudo({ name: 'addi', rd, rs1: 0, imm: small }, { name: 'slli', rd, rs1: rd, imm: tz });
      }
      const items = [{ name: 'lui', rd, imm: hi20(v) }];
      if (lo !== 0) items.push({ name: 'addi', rd, rs1: rd, imm: lo });
      return pseudo(...items);
    }
    case 'la':
    case 'lla': {
      const rd = R(0, 'rd');
      const off = c.target(ops[1]) - c.pc;
      return pseudo({ name: 'auipc', rd, imm: hi20(off) }, { name: 'addi', rd, rs1: rd, imm: lo12(off) });
    }
    case 'mv':   return pseudo({ name: 'addi', rd: R(0, 'rd'), rs1: R(1, 'rs'), imm: 0 });
    case 'not':  return pseudo({ name: 'xori', rd: R(0, 'rd'), rs1: R(1, 'rs'), imm: -1 });
    case 'neg':  return pseudo({ name: 'sub', rd: R(0, 'rd'), rs1: 0, rs2: R(1, 'rs') });
    case 'seqz': return pseudo({ name: 'sltiu', rd: R(0, 'rd'), rs1: R(1, 'rs'), imm: 1 });
    case 'snez': return pseudo({ name: 'sltu', rd: R(0, 'rd'), rs1: 0, rs2: R(1, 'rs') });
    case 'sltz': return pseudo({ name: 'slt', rd: R(0, 'rd'), rs1: R(1, 'rs'), rs2: 0 });
    case 'sgtz': return pseudo({ name: 'slt', rd: R(0, 'rd'), rs1: 0, rs2: R(1, 'rs') });
    case 'j':    return pseudo({ name: 'jal', rd: 0, imm: c.target(ops[0]) - c.pc, target: ops[0] });
    case 'jr':   return pseudo({ name: 'jalr', rd: 0, rs1: R(0, 'rs'), imm: 0 });
    case 'ret':  return pseudo({ name: 'jalr', rd: 0, rs1: 1, imm: 0 });
    case 'call':
    case 'tail': {
      // auipc gets within 4 KiB of the target; jalr adds the rest. call links
      // through ra; tail uses t1 for the address and does not link (rd = zero).
      const off = c.target(ops[0]) - c.pc;
      const tmp = mn === 'call' ? 1 : 6;
      return pseudo({ name: 'auipc', rd: tmp, imm: hi20(off) },
                    { name: 'jalr', rd: mn === 'call' ? 1 : 0, rs1: tmp, imm: lo12(off), target: ops[0] });
    }
    case 'beqz': return pseudo(branchTo('beq', R(0, 'rs'), 0, ops[1]));
    case 'bnez': return pseudo(branchTo('bne', R(0, 'rs'), 0, ops[1]));
    case 'blez': return pseudo(branchTo('bge', 0, R(0, 'rs'), ops[1]));
    case 'bgez': return pseudo(branchTo('bge', R(0, 'rs'), 0, ops[1]));
    case 'bltz': return pseudo(branchTo('blt', R(0, 'rs'), 0, ops[1]));
    case 'bgtz': return pseudo(branchTo('blt', 0, R(0, 'rs'), ops[1]));
    case 'bgt':  return pseudo(branchTo('blt', R(1, 'rt'), R(0, 'rs'), ops[2]));
    case 'ble':  return pseudo(branchTo('bge', R(1, 'rt'), R(0, 'rs'), ops[2]));
    case 'bgtu': return pseudo(branchTo('bltu', R(1, 'rt'), R(0, 'rs'), ops[2]));
    case 'bleu': return pseudo(branchTo('bgeu', R(1, 'rt'), R(0, 'rs'), ops[2]));
  }

  // Not an instruction we know.
  let msg = `'${mn}' is not an instruction this assembler knows`;
  const near = closest(mn, Object.keys(INSTR).concat(Object.keys(PSEUDO)));
  if (near) msg += `. Did you mean '${near}'?`;
  if (n === 0 && /^[A-Za-z_.$][\w.$]*$/.test(mn)) msg += ` If '${mn}' is meant to be a label, it needs a colon: ${mn}:`;
  if (mn === 'subi') msg = "there is no 'subi' in RISC-V: add a negative number instead (addi rd, rs1, -n)";
  throw new AsmError(msg);
}

// --- Encoding: fields -> 32-bit word ---------------------------------------

function encode(f) {
  const d = INSTR[f.name];
  const rd = f.rd | 0, rs1 = f.rs1 | 0, rs2 = f.rs2 | 0;
  let imm = f.imm | 0;
  if (f.imm !== undefined && (f.imm > 0xffffffff || f.imm < -0x80000000)) {
    throw new AsmError(`${f.imm} is far too big for any immediate field`);
  }
  switch (d.fmt) {
    case 'R':
      return ((d.f7 << 25) | (rs2 << 20) | (rs1 << 15) | (d.f3 << 12) | (rd << 7) | d.op) >>> 0;
    case 'I': case 'L': case 'JR':
      checkImm12(f.imm, f.name, d.fmt);
      return (((imm & 0xfff) << 20) | (rs1 << 15) | (d.f3 << 12) | (rd << 7) | d.op) >>> 0;
    case 'SH':
      if (f.imm < 0 || f.imm > 31) throw new AsmError(`shift amount ${f.imm} is out of range: registers have 32 bits, so '${f.name}' shifts by 0 to 31`);
      return ((d.f7 << 25) | (imm << 20) | (rs1 << 15) | (d.f3 << 12) | (rd << 7) | d.op) >>> 0;
    case 'S':
      checkImm12(f.imm, f.name, d.fmt);
      return ((((imm >> 5) & 0x7f) << 25) | (rs2 << 20) | (rs1 << 15) | (d.f3 << 12) | ((imm & 0x1f) << 7) | d.op) >>> 0;
    case 'B':
      if (imm & 1) throw new AsmError(`branch offset ${imm} is odd; targets must be at even addresses`);
      if (imm < -4096 || imm > 4094) {
        throw new AsmError(`the branch target '${f.target}' is ${imm} bytes away, but a branch can only reach -4096..+4094 bytes (its offset has just 13 bits). ` +
          `Branch the other way over a jump instead: j reaches ±1 MiB`);
      }
      return ((((imm >> 12) & 1) << 31) | (((imm >> 5) & 0x3f) << 25) | (rs2 << 20) | (rs1 << 15) | (d.f3 << 12) |
              (((imm >> 1) & 0xf) << 8) | (((imm >> 11) & 1) << 7) | d.op) >>> 0;
    case 'U':
      if (f.imm < 0 || f.imm > 0xfffff) {
        throw new AsmError(`'${f.name}' takes a 20-bit number (0..0xFFFFF, i.e. 0..1048575) which becomes the UPPER 20 bits of the register; ${f.imm} is outside that. To load a whole 32-bit value, use li`);
      }
      return ((imm << 12) | (rd << 7) | d.op) >>> 0;
    case 'J':
      if (imm & 1) throw new AsmError(`jump offset ${imm} is odd; targets must be at even addresses`);
      if (imm < -1048576 || imm > 1048574) throw new AsmError(`the jump target '${f.target}' is ${imm} bytes away; jal reaches only ±1 MiB. Use call (auipc + jalr) for far targets`);
      return ((((imm >> 20) & 1) << 31) | (((imm >> 1) & 0x3ff) << 21) | (((imm >> 11) & 1) << 20) |
              (((imm >> 12) & 0xff) << 12) | (rd << 7) | d.op) >>> 0;
    case 'SYS':
      return d.word;
  }
  throw new Error('encode: unknown format ' + d.fmt);
}

function checkImm12(v, name, fmt) {
  if (v >= -2048 && v <= 2047) return;
  const why = (fmt === 'L' || fmt === 'S')
    ? `'${name}' keeps its offset in just 12 bits of the instruction word. For an address further away, compute it into a register first (la, or li + add) and use offset 0`
    : `'${name}' keeps its immediate in just 12 bits of the instruction word. For a bigger constant, load it into a register first (li t0, ${v}) and use the register form of the instruction`;
  throw new AsmError(`immediate ${v} does not fit in 12 signed bits (-2048..2047). ${why}`);
}

// --- The assembler proper ---------------------------------------------------

const DIRECTIVES_IGNORED = new Set(['.globl', '.global', '.local', '.type', '.size', '.file', '.ident', '.option', '.attribute', '.weak', '.hidden', '.cfi_startproc', '.cfi_endproc']);
const DATA_SECTIONS = ['.data', '.rodata', '.bss', '.sdata', '.sbss', '.srodata'];

/**
 * Assemble RV32IM source text.
 *   opts.ramBase  (default 0x80000000): where RAM, and the code, start
 *   opts.memSize  (default 65536): bytes of RAM
 *   opts.dataBase (default: the first 4 KiB boundary after the code, at least ramBase + 0x1000)
 * Returns a program object; program.ok is false and program.errors is filled if anything is wrong.
 */
function assemble(source, opts = {}) {
  const ramBase = (opts.ramBase === undefined ? 0x80000000 : opts.ramBase) >>> 0;
  const memSize = opts.memSize || 65536;
  const textBase = ramBase;
  const srcLines = String(source).replace(/\r\n?/g, '\n').split('\n');
  const errors = [];
  const err = (line, message) => errors.push({ line, message });

  const size = { text: 0, data: 0 };
  let sec = 'text';
  const syms = new Map();    // name -> {kind: 'label'|'equ', sec, offset, value, line}
  const locals = new Map();  // "1" -> [{seq, sec, offset}], for 1: / 1b / 1f
  const stmts = [];
  const lines = srcLines.map((text, i) => ({ lineNo: i + 1, text, labels: [], instrs: [], data: null, error: null }));
  // Every label name in the file, so pass 1 can tell "a label defined further down"
  // from "a name that does not exist".
  const allLabels = new Set();
  for (const raw of srcLines) {
    let s = stripComment(raw), m;
    while ((m = /^\s*([A-Za-z_.$][\w.$]*)\s*:/.exec(s))) { allLabels.add(m[1]); s = s.slice(m[0].length); }
  }

  // ---- Pass 1: find every label's section and offset, and every statement's size.
  srcLines.forEach((raw, idx) => {
    const lineNo = idx + 1, seq = idx;
    try {
      let s = stripComment(raw);
      let m;
      while ((m = /^\s*([A-Za-z_.$][\w.$]*|\d+)\s*:/.exec(s))) {
        const name = m[1];
        s = s.slice(m[0].length);
        lines[idx].labels.push(name);
        if (/^\d+$/.test(name)) {
          if (!locals.has(name)) locals.set(name, []);
          locals.get(name).push({ seq, sec, offset: size[sec] });
        } else if (syms.has(name)) {
          throw new AsmError(`the label '${name}' is already defined on line ${syms.get(name).line}`);
        } else if (name.toLowerCase() in REG_NUM) {
          throw new AsmError(`'${name}' is a register name, so it cannot be a label`);
        } else {
          syms.set(name, { kind: 'label', sec, offset: size[sec], line: lineNo });
        }
      }
      s = s.trim();
      if (!s) return;
      m = /^(\S+)\s*(.*)$/.exec(s);
      const mn = m[1].toLowerCase(), rest = m[2];
      const st = { lineNo, seq, sec, offset: size[sec], mn, rest, kind: null, bad: false };

      if (mn[0] === '.') {
        // ---- Directives
        if (mn === '.text' || (mn === '.section' && /^\.text/.test(rest.trim()))) { sec = 'text'; return; }
        if (DATA_SECTIONS.includes(mn) || (mn === '.section' && DATA_SECTIONS.some((d) => rest.trim().startsWith(d)))) { sec = 'data'; return; }
        if (mn === '.section') throw new AsmError(`unknown section '${rest.trim()}': use .text for code and .data for variables`);
        if (DIRECTIVES_IGNORED.has(mn)) return;
        if (mn === '.equ' || mn === '.set') {
          const ops = splitOperands(rest);
          if (ops.length !== 2 || !/^[A-Za-z_.$][\w.$]*$/.test(ops[0])) throw new AsmError(`'${mn}' needs a name and a value: ${mn} NAME, 42`);
          const r = evalExpr(ops[1], makeScope(1, seq, true));
          if (r.usedLabel) throw new AsmError(`'${mn}' here takes a plain number, not a label address`);
          if (syms.has(ops[0])) throw new AsmError(`'${ops[0]}' is already defined on line ${syms.get(ops[0]).line}`);
          syms.set(ops[0], { kind: 'equ', value: r.value, line: lineNo });
          return;
        }
        st.kind = 'data';
        st.bytes = dataBytes(st, 1);
        stmts.push(st);
        size[sec] += st.bytes.length;
        return;
      }

      // ---- Instructions
      st.kind = 'instr';
      if (sec !== 'text') {
        throw new AsmError(`instructions belong in .text, but this line is in the data section. Put a '.text' line above your code (.data is for variables)`);
      }
      if (size.text % 4 !== 0) {
        throw new AsmError(`this instruction would start at an address that is not a multiple of 4, because of the data above it. Add '.align 2' before it`);
      }
      st.ops = splitOperands(rest);
      stmts.push(st);
      try {
        const ex = expand(mn, st.ops, makeCtx(1, st, 0));
        st.count = ex.items.length;
      } catch (e) {
        st.count = 1;
        st.bad = true;
        throw e;
      } finally {
        size.text += st.count * 4;
      }
    } catch (e) {
      if (!(e instanceof AsmError)) throw e;
      err(lineNo, e.message);
    }
  });

  // ---- Lay the sections out in memory.
  const textSize = size.text;
  const dataBase = (opts.dataBase !== undefined ? opts.dataBase
    : textBase + Math.max(0x1000, Math.ceil(textSize / 0x1000) * 0x1000)) >>> 0;
  const dataSize = size.data;
  const ramEnd = ramBase + memSize;
  if (opts.dataBase !== undefined && dataBase < textBase + textSize && dataSize > 0) {
    err(0, `.data at ${hex32(dataBase)} would overlap the code, which runs from ${hex32(textBase)} to ${hex32(textBase + textSize - 1)}`);
  }
  if (dataBase + dataSize > ramEnd || textBase + textSize > ramEnd) {
    err(0, `the program does not fit in memory: RAM ends at ${hex32(ramEnd - 1)}`);
  }
  const base = { text: textBase, data: dataBase };
  for (const s of syms.values()) if (s.kind === 'label') s.value = base[s.sec] + s.offset;
  for (const list of locals.values()) for (const d of list) d.addr = base[d.sec] + d.offset;

  const textBytes = new Uint8Array(textSize);
  const dataBytesOut = new Uint8Array(dataSize);
  const out = { text: textBytes, data: dataBytesOut };
  const instrs = [];

  // ---- Pass 2: now every label has an address, produce the bytes.
  if (!errors.some((e) => e.line === 0)) {
    for (const st of stmts) {
      if (st.bad) continue;
      const pc = base[st.sec] + st.offset;
      const L = lines[st.lineNo - 1];
      try {
        if (st.kind === 'data') {
          const bytes = dataBytes(st, 2);
          out[st.sec].set(bytes, st.offset);
          L.data = { addr: pc, bytes, sec: st.sec };
        } else {
          const ex = expand(st.mn, st.ops, makeCtx(2, st, pc));
          const recs = ex.items.map((f, k) => {
            const word = encode(f);
            return { addr: pc + 4 * k, word, line: st.lineNo, pseudo: ex.pseudo ? st.mn : null, fields: f };
          });
          for (const r of recs) {
            const o = r.addr - textBase;
            textBytes[o] = r.word & 0xff; textBytes[o + 1] = (r.word >>> 8) & 0xff;
            textBytes[o + 2] = (r.word >>> 16) & 0xff; textBytes[o + 3] = r.word >>> 24;
            instrs.push(r);
            L.instrs.push(r);
          }
        }
      } catch (e) {
        if (!(e instanceof AsmError)) throw e;
        err(st.lineNo, e.message);
      }
    }
  }

  // Data directives: turn one directive into bytes. In pass 1 labels count as 0
  // (only the number of bytes matters then); in pass 2 they are real addresses.
  function dataBytes(st, pass) {
    const mn = st.mn, rest = st.rest;
    const ops = splitOperands(rest);
    const scope = makeScope(pass, st.seq, pass === 2);
    const strictNum = (e, what) => {
      const r = evalExpr(e, makeScope(pass, st.seq, true));
      if (r.usedLabel) throw new AsmError(`${what} must be a plain number`);
      return r.value;
    };
    const ints = (width, lo, hi) => {
      if (!ops.length) throw new AsmError(`'${mn}' needs at least one value`);
      const bytes = [];
      for (const o of ops) {
        const v = evalExpr(o, scope).value;
        if (v < lo || v > hi) throw new AsmError(`${v} does not fit in ${width} byte${width > 1 ? 's' : ''} (${lo}..${hi})`);
        for (let i = 0; i < width; i++) bytes.push((v >>> (8 * i)) & 0xff); // little-endian: low byte first
      }
      return bytes;
    };
    switch (mn) {
      case '.word': case '.4byte': case '.long': return ints(4, -0x80000000, 0xffffffff);
      case '.half': case '.2byte': case '.short': return ints(2, -0x8000, 0xffff);
      case '.byte': return ints(1, -0x80, 0xff);
      case '.ascii': case '.asciz': case '.string': {
        if (!ops.length) throw new AsmError(`'${mn}' needs a string in double quotes`);
        const bytes = [];
        for (const o of ops) {
          bytes.push(...parseString(o));
          if (mn !== '.ascii') bytes.push(0); // .asciz/.string add the terminating NUL byte
        }
        return bytes;
      }
      case '.space': case '.skip': case '.zero': {
        if (ops.length < 1 || ops.length > 2) throw new AsmError(`'${mn}' needs a size: ${mn} 16  (or ${mn} 16, fill)`);
        const n = strictNum(ops[0], 'the size');
        if (n < 0 || n > memSize) throw new AsmError(`'${mn} ${n}': the size must be between 0 and ${memSize}`);
        const fill = ops.length === 2 ? strictNum(ops[1], 'the fill byte') & 0xff : 0;
        return new Array(n).fill(fill);
      }
      case '.align': case '.p2align': case '.balign': {
        if (ops.length < 1) throw new AsmError(`'${mn}' needs an alignment`);
        const v = strictNum(ops[0], 'the alignment');
        // On RISC-V, .align n means 2^n bytes (like .p2align); .balign n means n bytes.
        const align = mn === '.balign' ? v : 2 ** v;
        if (!(align >= 1 && align <= 4096) || (align & (align - 1))) throw new AsmError(`alignment ${align} must be a power of two between 1 and 4096`);
        const pos = size[st.sec];
        const pad = (align - (pos % align)) % align;
        if (st.sec === 'text') {
          // Pad code with zero bytes up to a 4-byte boundary, then with nops,
          // exactly as LLVM's assembler does.
          const bytes = new Array(pad % 4).fill(0);
          for (let i = 0; i < Math.floor(pad / 4); i++) bytes.push(0x13, 0x00, 0x00, 0x00);
          return bytes;
        }
        return new Array(pad).fill(0);
      }
    }
    throw new AsmError(`unknown directive '${mn}'. Known: .text .data .word .half .byte .ascii .asciz .string .space .align .globl .equ`);
  }

  // The scope used to look names up while evaluating expressions.
  function makeScope(pass, seq, strict) {
    return {
      strict,
      lookup(name) {
        const s = syms.get(name);
        if (!s) return pass === 1 && allLabels.has(name) ? { value: 0, label: true } : undefined;
        if (s.kind === 'equ') return { value: s.value, label: false };
        return { value: pass === 1 ? 0 : s.value, label: true };
      },
      local(n, dir, text) {
        const list = locals.get(n) || [];
        // 1b: the nearest '1:' at or above this line; 1f: the nearest one below it.
        const d = dir === 'b' ? list.filter((x) => x.seq <= seq).pop() : list.find((x) => x.seq > seq);
        if (!d) {
          if (pass === 1) return 0;
          throw new AsmError(`'${text}' refers to the nearest '${n}:' ${dir === 'b' ? 'above (b = backwards)' : 'below (f = forwards)'}, and there isn't one`);
        }
        return pass === 1 ? 0 : d.addr;
      },
      suggest(name) {
        return closest(name, [...syms.keys()]);
      },
    };
  }

  // The context expand() uses to turn operand text into values.
  function makeCtx(pass, st, pc) {
    const scope = makeScope(pass, st.seq, pass === 2);
    return {
      pc,
      reg: parseReg,
      imm: (e) => evalExpr(e, scope).value,
      target(e) {
        const r = evalExpr(e, scope);
        if (pass === 2 && !r.usedLabel) throw new AsmError(`the target must be a label (like loop, or 1b / 1f), not the number '${e}'`);
        return r.value;
      },
      constant(e) {
        const r = evalExpr(e, makeScope(pass, st.seq, true));
        if (r.usedLabel) throw new AsmError(`'${st.mn}' loads a number, and '${e.trim()}' is a label (an address). To put a label's address in a register, use la ${st.ops[0]}, ${e.trim()}`);
        return r.value;
      },
    };
  }

  errors.sort((a, b) => a.line - b.line);
  for (const e of errors) if (e.line > 0 && !lines[e.line - 1].error) lines[e.line - 1].error = e.message;

  const symbols = Object.create(null);
  const equs = Object.create(null);
  for (const [name, s] of syms) (s.kind === 'label' ? symbols : equs)[name] = s.value;
  const entry = symbols._start !== undefined ? symbols._start : symbols.main !== undefined ? symbols.main : textBase;

  return makeProgram({
    ok: errors.length === 0, errors,
    ramBase, memSize, stackTop: ramBase + memSize,
    textBase, textSize, textBytes, dataBase, dataSize, dataBytes: dataBytesOut,
    instrs, lines, symbols, equs, entry,
  });
}

// Add lookup helpers to an assembled program.
function makeProgram(p) {
  p.byAddr = new Map(p.instrs.map((r) => [r.addr, r]));
  // Labels sorted by address; ".L..." names are assembler-internal and skipped.
  const labels = Object.entries(p.symbols).filter(([n]) => !n.startsWith('.L')).map(([name, addr]) => ({ name, addr })).sort((a, b) => a.addr - b.addr);
  p.labelList = labels;
  p.inText = (a) => a >= p.textBase && a < p.textBase + p.textSize;
  p.inData = (a) => a >= p.dataBase && a < p.dataBase + p.dataSize;
  // The label exactly at addr, if any.
  p.labelAt = (addr) => { const l = labels.find((x) => x.addr === addr); return l ? l.name : null; };
  // "fact+12" for an address inside the code or data, or null.
  p.symbolize = (addr) => {
    addr >>>= 0;
    const inT = p.inText(addr), inD = p.inData(addr);
    if (!inT && !inD) return null;
    let best = null;
    for (const l of labels) {
      if (l.addr > addr) break;
      if ((inT && p.inText(l.addr)) || (inD && p.inData(l.addr))) best = l;
    }
    if (!best) return null;
    return addr === best.addr ? best.name : `${best.name}+${addr - best.addr}`;
  };
  // Is v the address just after a call (jal/jalr that writes ra)? Then it is a return address.
  p.isReturnAddress = (v) => {
    const r = p.byAddr.get(((v >>> 0) - 4) >>> 0);
    if (!r) return false;
    const d = decode(r.word);
    return (d.name === 'jal' || d.name === 'jalr') && d.rd === 1;
  };
  return p;
}

// ===========================================================================
// 3. Decoder: 32-bit word -> fields
// ===========================================================================

const OPCODE_NAMES = {
  0x33: 'OP: register-register arithmetic',
  0x13: 'OP-IMM: arithmetic with an immediate',
  0x03: 'LOAD: read memory into a register',
  0x23: 'STORE: write a register to memory',
  0x63: 'BRANCH: conditional jump, pc-relative',
  0x37: 'LUI: load upper immediate',
  0x17: 'AUIPC: add upper immediate to pc',
  0x6f: 'JAL: jump and link, pc-relative',
  0x67: 'JALR: jump and link to register + offset',
  0x73: 'SYSTEM: ecall / ebreak',
};

// Field layouts of each format, as [name, high bit, low bit, colour class].
const FIELD_LAYOUT = {
  R:   [['funct7', 31, 25, 'f7'], ['rs2', 24, 20, 'rs2'], ['rs1', 19, 15, 'rs1'], ['funct3', 14, 12, 'f3'], ['rd', 11, 7, 'rd'], ['opcode', 6, 0, 'op']],
  I:   [['imm[11:0]', 31, 20, 'imm'], ['rs1', 19, 15, 'rs1'], ['funct3', 14, 12, 'f3'], ['rd', 11, 7, 'rd'], ['opcode', 6, 0, 'op']],
  SH:  [['funct7', 31, 25, 'f7'], ['shamt', 24, 20, 'imm'], ['rs1', 19, 15, 'rs1'], ['funct3', 14, 12, 'f3'], ['rd', 11, 7, 'rd'], ['opcode', 6, 0, 'op']],
  S:   [['imm[11:5]', 31, 25, 'imm'], ['rs2', 24, 20, 'rs2'], ['rs1', 19, 15, 'rs1'], ['funct3', 14, 12, 'f3'], ['imm[4:0]', 11, 7, 'imm'], ['opcode', 6, 0, 'op']],
  B:   [['imm[12]', 31, 31, 'imm'], ['imm[10:5]', 30, 25, 'imm'], ['rs2', 24, 20, 'rs2'], ['rs1', 19, 15, 'rs1'], ['funct3', 14, 12, 'f3'], ['imm[4:1]', 11, 8, 'imm'], ['imm[11]', 7, 7, 'imm'], ['opcode', 6, 0, 'op']],
  U:   [['imm[31:12]', 31, 12, 'imm'], ['rd', 11, 7, 'rd'], ['opcode', 6, 0, 'op']],
  J:   [['imm[20]', 31, 31, 'imm'], ['imm[10:1]', 30, 21, 'imm'], ['imm[11]', 20, 20, 'imm'], ['imm[19:12]', 19, 12, 'imm'], ['rd', 11, 7, 'rd'], ['opcode', 6, 0, 'op']],
  SYS: [['funct12', 31, 20, 'f7'], ['rs1', 19, 15, 'rs1'], ['funct3', 14, 12, 'f3'], ['rd', 11, 7, 'rd'], ['opcode', 6, 0, 'op']],
};
const FORMAT_NAMES = { R: 'R-type', I: 'I-type', SH: 'I-type (shift)', S: 'S-type', B: 'B-type', U: 'U-type', J: 'J-type', SYS: 'I-type (system)' };

/** Decode a 32-bit word. Returns {name, fmt, rd, rs1, rs2, imm, ...}; name is null if illegal (see .why). */
function decode(word) {
  const w = word | 0;
  const op = w & 0x7f, rd = (w >>> 7) & 31, f3 = (w >>> 12) & 7, rs1 = (w >>> 15) & 31, rs2 = (w >>> 20) & 31, f7 = (w >>> 25) & 0x7f;
  const d = { word: w >>> 0, op, rd, rs1, rs2, f3, f7, imm: 0, name: null, fmt: null, why: null };
  switch (op) {
    case 0x33: {
      d.fmt = 'R';
      const tbl = f7 === 0 ? ['add', 'sll', 'slt', 'sltu', 'xor', 'srl', 'or', 'and']
        : f7 === 0x20 ? [ 'sub', null, null, null, null, 'sra', null, null]
        : f7 === 1 ? ['mul', 'mulh', 'mulhsu', 'mulhu', 'div', 'divu', 'rem', 'remu'] : [];
      d.name = tbl[f3] || null;
      break;
    }
    case 0x13:
      if (f3 === 1 || f3 === 5) {
        d.fmt = 'SH'; d.imm = rs2;
        d.name = f3 === 1 ? (f7 === 0 ? 'slli' : null) : (f7 === 0 ? 'srli' : f7 === 0x20 ? 'srai' : null);
      } else {
        d.fmt = 'I'; d.imm = w >> 20;
        d.name = ['addi', null, 'slti', 'sltiu', 'xori', null, 'ori', 'andi'][f3];
      }
      break;
    case 0x03: d.fmt = 'I'; d.imm = w >> 20; d.name = ['lb', 'lh', 'lw', null, 'lbu', 'lhu', null, null][f3]; break;
    case 0x23: d.fmt = 'S'; d.imm = ((w >> 25) << 5) | ((w >>> 7) & 31); d.name = ['sb', 'sh', 'sw'][f3] || null; break;
    case 0x63:
      d.fmt = 'B';
      d.imm = ((w >> 31) << 12) | (((w >>> 7) & 1) << 11) | (((w >>> 25) & 0x3f) << 5) | (((w >>> 8) & 0xf) << 1);
      d.name = ['beq', 'bne', null, null, 'blt', 'bge', 'bltu', 'bgeu'][f3];
      break;
    case 0x37: d.fmt = 'U'; d.imm = w & ~0xfff; d.name = 'lui'; break;
    case 0x17: d.fmt = 'U'; d.imm = w & ~0xfff; d.name = 'auipc'; break;
    case 0x6f:
      d.fmt = 'J';
      d.imm = ((w >> 31) << 20) | (((w >>> 12) & 0xff) << 12) | (((w >>> 20) & 1) << 11) | (((w >>> 21) & 0x3ff) << 1);
      d.name = 'jal';
      break;
    case 0x67: d.fmt = 'I'; d.imm = w >> 20; d.name = f3 === 0 ? 'jalr' : null; break;
    case 0x73:
      d.fmt = 'SYS';
      d.name = d.word === 0x73 ? 'ecall' : d.word === 0x00100073 ? 'ebreak' : null;
      if (!d.name) d.why = 'This is a SYSTEM instruction such as a CSR access (csrr, csrw...). Those belong to the kernel chapters; the playground simulates only RV32IM user code.';
      break;
    default:
      d.fmt = null;
  }
  if (!d.name && !d.why) {
    if (d.word === 0) d.why = 'The all-zeros word is deliberately not an instruction in RISC-V, so a CPU that runs into empty memory stops at once instead of doing something odd.';
    else if (!d.fmt) d.why = `Its opcode (low 7 bits) is 0b${op.toString(2).padStart(7, '0')}, which is not an RV32IM opcode. Is this data rather than code?`;
    else d.why = `The opcode is ${OPCODE_NAMES[op].split(':')[0]}, but the funct3/funct7 combination (${f3}/${f7}) is not an RV32IM instruction.`;
  }
  return d;
}

/** Turn a decoded instruction back into text (no pseudo-instruction aliases). */
function disasm(d, pc, symbolize) {
  if (!d.name) return '(not an instruction)';
  const r = (i) => ABI_NAMES[i];
  const tgt = (a) => { a >>>= 0; const s = symbolize && symbolize(a); return s || hex32(a); };
  switch (d.fmt) {
    case 'R': return `${d.name} ${r(d.rd)}, ${r(d.rs1)}, ${r(d.rs2)}`;
    case 'I':
      if (d.op === 0x03 || d.op === 0x67) return `${d.name} ${r(d.rd)}, ${d.imm}(${r(d.rs1)})`;
      return `${d.name} ${r(d.rd)}, ${r(d.rs1)}, ${d.imm}`;
    case 'SH': return `${d.name} ${r(d.rd)}, ${r(d.rs1)}, ${d.imm}`;
    case 'S': return `${d.name} ${r(d.rs2)}, ${d.imm}(${r(d.rs1)})`;
    case 'B': return `${d.name} ${r(d.rs1)}, ${r(d.rs2)}, ${tgt(pc + d.imm)}`;
    case 'U': return `${d.name} ${r(d.rd)}, 0x${(d.imm >>> 12).toString(16)}`;
    case 'J': return `jal ${r(d.rd)}, ${tgt(pc + d.imm)}`;
    case 'SYS': return d.name;
  }
  return '?';
}

// ===========================================================================
// 4. The machine
// ===========================================================================

// A Trap is the CPU refusing to go on: bad address, illegal instruction...
// It is thrown before anything is changed, so the state is the one just before.
class Trap extends Error {}

class Machine {
  constructor(opts = {}) {
    this.ramBase = (opts.ramBase === undefined ? 0x80000000 : opts.ramBase) >>> 0;
    this.memSize = opts.memSize || 65536;
    this.maxSteps = opts.maxSteps || 100000;
    this.historyLimit = Math.max(10000, opts.historyLimit || 20000);
    this.mem = new Uint8Array(this.memSize);
    this.regs = new Int32Array(32);
    this.program = null;
    this.reset();
  }

  /** One past the last byte of RAM: where sp starts. */
  get stackTop() { return this.ramBase + this.memSize; }

  /** Load an assembled program (from assemble()) and reset. */
  load(program) {
    if (!program.ok) throw new Error('cannot load a program that has errors');
    if (program.ramBase !== this.ramBase || program.memSize !== this.memSize) {
      this.ramBase = program.ramBase;
      this.memSize = program.memSize;
      this.mem = new Uint8Array(this.memSize);
    }
    this.program = program;
    this.reset();
  }

  /** Put everything back as it was before the first instruction ran. */
  reset() {
    this.mem.fill(0);
    this.regs.fill(0);
    const p = this.program;
    if (p) {
      this.mem.set(p.textBytes, p.textBase - this.ramBase);
      this.mem.set(p.dataBytes, p.dataBase - this.ramBase);
    }
    this.regs[2] = this.stackTop | 0;    // sp: the top of RAM; the stack grows down from here
    this.pc = p ? p.entry : this.ramBase;
    this.output = '';
    this.halted = false;                  // true after exit, ebreak or a trap
    this.stop = null;                     // why it halted: {kind, message}
    this.steps = 0;
    this.frames = [];                     // call frames: [{name, target, spAtCall, ret}]
    this.tags = new Map();                // stack word offset -> register number last stored there
    this.history = [];                    // undo records, one per step
  }

  reg(i) { return this.regs[i]; }

  /** Execute one instruction. Returns null, or a stop {kind, message} if the program halted. */
  step() {
    if (this.halted) return this.stop;
    // The undo record: everything this step changes, with the old values.
    const d = { pc: this.pc, regs: [], mem: [], tags: [], out: this.output.length, frames: null };
    this._d = d;
    let stop = null;
    try {
      stop = this._exec();
    } catch (e) {
      if (!(e instanceof Trap)) throw e;
      stop = { kind: 'error', message: e.message };
    }
    if (stop) { this.halted = true; this.stop = stop; }
    else this.steps++;
    d.counted = !stop;
    this.history.push(d);
    if (this.history.length > this.historyLimit + 1000) this.history.splice(0, this.history.length - this.historyLimit);
    return stop;
  }

  /** Undo the last step. Returns false if there is no history left. */
  back() {
    const d = this.history.pop();
    if (!d) return false;
    for (let i = d.regs.length - 2; i >= 0; i -= 2) this.regs[d.regs[i]] = d.regs[i + 1];
    for (let i = d.mem.length - 2; i >= 0; i -= 2) this.mem[d.mem[i]] = d.mem[i + 1];
    for (let i = d.tags.length - 2; i >= 0; i -= 2) {
      if (d.tags[i + 1] === undefined) this.tags.delete(d.tags[i]); else this.tags.set(d.tags[i], d.tags[i + 1]);
    }
    if (d.frames) this.frames = d.frames;
    this.output = this.output.slice(0, d.out);
    this.pc = d.pc;
    if (d.counted) this.steps--;
    this.halted = false;
    this.stop = null;
    return true;
  }

  get canBack() { return this.history.length > 0; }
  get lastChange() { return this.history[this.history.length - 1] || null; }

  /**
   * Run until the program halts, pc reaches a breakpoint address, or maxSteps
   * instructions have run. Returns the reason as {kind, message}:
   * kind is 'exit' | 'ebreak' | 'error' (halted) or 'breakpoint' | 'cap' (paused).
   */
  run(opts = {}) {
    const cap = opts.maxSteps || this.maxSteps;
    const bps = opts.breakpoints;
    if (this.halted) return this.stop;
    for (let n = 0; n < cap; n++) {
      const s = this.step();
      if (s) return s;
      if (bps && bps.has(this.pc)) return { kind: 'breakpoint', message: `Paused at the breakpoint at ${hex32(this.pc)}.` };
    }
    return {
      kind: 'cap',
      message: `Paused after ${cap.toLocaleString('en-GB')} steps without the program exiting. That nearly always means an infinite loop: ` +
        `the program goes round the same instructions for ever. Press Step a few times and watch pc to see where it circles. ` +
        `(Programs end with li a7, 10 then ecall.)`,
    };
  }

  // --- Memory helpers ---

  _inRam(addr, size) {
    const off = (addr >>> 0) - this.ramBase;
    return off >= 0 && off + size <= this.memSize;
  }

  // Check a data access and return its offset into mem, or throw a Trap that explains.
  _addr(name, isLoad, rs1, imm, size) {
    const base = this.regs[rs1];
    const addr = (base + imm) >>> 0;
    const how = `${isLoad ? 'from' : 'to'} ${hex32(addr)}`;
    const calc = `(the address is ${ABI_NAMES[rs1]} = ${hex32(base)}, ${imm < 0 ? 'minus ' + -imm : 'plus ' + imm})`;
    if (!this._inRam(addr, size)) {
      const hint = addr < 0x1000
        ? 'Did you dereference a null-ish pointer, or use a register that was never set?'
        : rs1 === 2 && addr >= this.stackTop && addr < this.stackTop + 0x1000
          ? 'That is just above the top of the stack: did sp move the wrong way, or a frame get released twice?'
          : addr === this.stackTop ? 'That is one past the end of RAM: did a loop go too far?' : 'Check the base register and the offset.';
      throw new Trap(`${name} ${how}: no memory there ${calc}. RAM runs from ${hex32(this.ramBase)} to ${hex32(this.stackTop - 1)}. ${hint}`);
    }
    if (addr % size) {
      throw new Trap(`${name} ${how}: misaligned ${calc}. A ${size}-byte ${isLoad ? 'load' : 'store'} needs an address that is a multiple of ${size}; ` +
        `this one is ${addr % size} past one. (RISC-V lets hardware refuse misaligned accesses; this simulator always does, so the mistake is visible.)`);
    }
    return addr - this.ramBase;
  }

  // With data-uart, eight byte-wide registers answer at 0x10000000.
  _isUart(rs1, imm) {
    return this.uart && (((this.regs[rs1] + imm) >>> 0) & ~7) === 0x10000000;
  }

  _load(off, size, signed) {
    let v = 0;
    for (let i = 0; i < size; i++) v |= this.mem[off + i] << (8 * i); // little-endian
    if (size === 4) return v | 0;
    if (!signed) return v;
    return size === 1 ? (v << 24) >> 24 : (v << 16) >> 16;            // sign-extend
  }

  _store(off, size, v, srcReg) {
    const d = this._d;
    for (let i = 0; i < size; i++) {
      d.mem.push(off + i, this.mem[off + i]);
      this.mem[off + i] = (v >>> (8 * i)) & 0xff;
    }
    // Remember which register a word came from, so the stack panel can say "saved ra".
    const w = off & ~3;
    d.tags.push(w, this.tags.get(w));
    if (size === 4) this.tags.set(w, srcReg); else this.tags.delete(w);
  }

  _setReg(rd, v) {
    if (rd === 0) return;                 // x0 ignores writes
    this._d.regs.push(rd, this.regs[rd]);
    this.regs[rd] = v | 0;
  }

  _print(s) {
    if (this.output.length > 100000) throw new Trap('The program has printed more than 100,000 characters: stopping here (is a print inside an endless loop?).');
    this.output += s;
  }

  _setFrames(f) {
    if (!this._d.frames) this._d.frames = this.frames;
    this.frames = f;
  }

  // Make sure pc points at an instruction of this program, or explain why not.
  _checkFetch(pc) {
    const p = this.program;
    if (pc % 4) throw new Trap(`pc = ${hex32(pc)} is not a multiple of 4. Instructions are 4 bytes long and must start at 4-byte boundaries; a jump (jalr or ret) went to a bad address.`);
    if (!this._inRam(pc, 4)) {
      if (pc === 0) throw new Trap('pc = 0x00000000: no memory there, so there is no instruction to fetch. Execution jumped to address 0. The usual cause is a ret while ra = 0: returning from the first function, which nobody called. End the program with li a7, 10 and ecall instead.');
      throw new Trap(`pc = ${hex32(pc)}: no memory there, so there is no instruction to fetch. A jump went somewhere wild: check the register a jalr or ret used (is ra what you think?).`);
    }
    if (!p || p.inText(pc)) return;
    const end = p.textBase + p.textSize;
    if (pc === end) throw new Trap(`pc = ${hex32(pc)} is just past your last instruction: the program ran off the end of its code. A CPU does not stop when your code runs out; it fetches whatever bytes come next. End the program with li a7, 10 and ecall (exit).`);
    if (p.inData(pc)) throw new Trap(`pc = ${hex32(pc)} is inside .data${p.symbolize(pc) ? ' (' + p.symbolize(pc) + ')' : ''}: the CPU was about to run your variables as if they were code. A jump or return went to the wrong place.`);
    throw new Trap(`pc = ${hex32(pc)} is outside your program's code (${hex32(p.textBase)}..${hex32(end - 1)}). A jump or return went to the wrong place: check ra and any jalr target.`);
  }

  // Fetch, decode, execute one instruction.
  _exec() {
    const pc = this.pc >>> 0;
    this._checkFetch(pc);
    const w = this._load(pc - this.ramBase, 4, false);
    const ins = decode(w);
    if (!ins.name) throw new Trap(`pc = ${hex32(pc)}: the word ${hex32(w)} is not an RV32IM instruction. ${ins.why}`);
    const R = this.regs;
    const a = R[ins.rs1], b = R[ins.rs2], imm = ins.imm;
    let next = (pc + 4) >>> 0;
    switch (ins.name) {
      // Register-register arithmetic. |0 keeps results as 32-bit signed integers.
      case 'add':  this._setReg(ins.rd, a + b); break;
      case 'sub':  this._setReg(ins.rd, a - b); break;
      case 'sll':  this._setReg(ins.rd, a << (b & 31)); break;
      case 'srl':  this._setReg(ins.rd, a >>> (b & 31)); break;
      case 'sra':  this._setReg(ins.rd, a >> (b & 31)); break;
      case 'slt':  this._setReg(ins.rd, a < b ? 1 : 0); break;
      case 'sltu': this._setReg(ins.rd, (a >>> 0) < (b >>> 0) ? 1 : 0); break;
      case 'xor':  this._setReg(ins.rd, a ^ b); break;
      case 'or':   this._setReg(ins.rd, a | b); break;
      case 'and':  this._setReg(ins.rd, a & b); break;
      // M extension. The high halves need 64-bit products: BigInt does that exactly.
      case 'mul':    this._setReg(ins.rd, Math.imul(a, b)); break;
      case 'mulh':   this._setReg(ins.rd, Number(BigInt.asIntN(32, (BigInt(a) * BigInt(b)) >> 32n))); break;
      case 'mulhsu': this._setReg(ins.rd, Number(BigInt.asIntN(32, (BigInt(a) * BigInt(b >>> 0)) >> 32n))); break;
      case 'mulhu':  this._setReg(ins.rd, Number(BigInt.asIntN(32, (BigInt(a >>> 0) * BigInt(b >>> 0)) >> 32n))); break;
      // Division never traps in RISC-V: dividing by zero gives all ones (-1) for the
      // quotient and the dividend for the remainder; -2^31 / -1 overflows to -2^31, remainder 0.
      case 'div':
        if (b === 0) this._setReg(ins.rd, -1);
        else if (a === -0x80000000 && b === -1) this._setReg(ins.rd, a);
        else this._setReg(ins.rd, Math.trunc(a / b));
        break;
      case 'divu': this._setReg(ins.rd, b === 0 ? -1 : Math.floor((a >>> 0) / (b >>> 0))); break;
      case 'rem':
        if (b === 0) this._setReg(ins.rd, a);
        else if (a === -0x80000000 && b === -1) this._setReg(ins.rd, 0);
        else this._setReg(ins.rd, a % b);
        break;
      case 'remu': this._setReg(ins.rd, b === 0 ? a : (a >>> 0) % (b >>> 0)); break;
      // Register-immediate arithmetic. imm is already sign-extended by decode().
      case 'addi':  this._setReg(ins.rd, a + imm); break;
      case 'slti':  this._setReg(ins.rd, a < imm ? 1 : 0); break;
      case 'sltiu': this._setReg(ins.rd, (a >>> 0) < (imm >>> 0) ? 1 : 0); break;
      case 'xori':  this._setReg(ins.rd, a ^ imm); break;
      case 'ori':   this._setReg(ins.rd, a | imm); break;
      case 'andi':  this._setReg(ins.rd, a & imm); break;
      case 'slli':  this._setReg(ins.rd, a << imm); break;
      case 'srli':  this._setReg(ins.rd, a >>> imm); break;
      case 'srai':  this._setReg(ins.rd, a >> imm); break;
      case 'lui':   this._setReg(ins.rd, imm); break;
      case 'auipc': this._setReg(ins.rd, pc + imm); break;
      // Loads and stores.
      case 'lb':  this._setReg(ins.rd, this._load(this._addr('lb', true, ins.rs1, imm, 1), 1, true)); break;
      case 'lh':  this._setReg(ins.rd, this._load(this._addr('lh', true, ins.rs1, imm, 2), 2, true)); break;
      case 'lw':  this._setReg(ins.rd, this._load(this._addr('lw', true, ins.rs1, imm, 4), 4, true)); break;
      case 'lbu': if (this._isUart(ins.rs1, imm)) { this._setReg(ins.rd, ((this.regs[ins.rs1] + imm) & 7) === 5 ? 0x60 : 0); break; }
        this._setReg(ins.rd, this._load(this._addr('lbu', true, ins.rs1, imm, 1), 1, false)); break;
      case 'lhu': this._setReg(ins.rd, this._load(this._addr('lhu', true, ins.rs1, imm, 2), 2, false)); break;
      case 'sb':  if (this._isUart(ins.rs1, imm)) { if (((this.regs[ins.rs1] + imm) & 7) === 0) this._print(String.fromCharCode(b & 0xff)); break; }
        this._store(this._addr('sb', false, ins.rs1, imm, 1), 1, b, ins.rs2); break;
      case 'sh':  this._store(this._addr('sh', false, ins.rs1, imm, 2), 2, b, ins.rs2); break;
      case 'sw':  this._store(this._addr('sw', false, ins.rs1, imm, 4), 4, b, ins.rs2); break;
      // Branches: compare, and if true, add the offset to pc.
      case 'beq':  if (a === b) next = (pc + imm) >>> 0; break;
      case 'bne':  if (a !== b) next = (pc + imm) >>> 0; break;
      case 'blt':  if (a < b) next = (pc + imm) >>> 0; break;
      case 'bge':  if (a >= b) next = (pc + imm) >>> 0; break;
      case 'bltu': if ((a >>> 0) < (b >>> 0)) next = (pc + imm) >>> 0; break;
      case 'bgeu': if ((a >>> 0) >= (b >>> 0)) next = (pc + imm) >>> 0; break;
      // Jumps. The target is worked out before rd is written, because rd may be rs1.
      case 'jal':
        next = (pc + imm) >>> 0;
        if (this.uart && ins.rd === 0 && next === pc) return { kind: 'exit', message: 'The hart is in its hang loop, jumping to itself. The program has done all it will do.' };
        this._setReg(ins.rd, pc + 4);
        this._trackCall(ins, pc, next);
        break;
      case 'jalr':
        next = ((a + imm) & ~1) >>> 0;
        this._setReg(ins.rd, pc + 4);
        this._trackCall(ins, pc, next);
        break;
      case 'ecall': return this._ecall();
      case 'ebreak': return { kind: 'ebreak', message: `Stopped at ebreak (${hex32(pc)}): a breakpoint instruction. The program is finished.` };
    }
    this.pc = next;
    return null;
  }

  // Follow calls and returns, so the stack panel can draw one frame per active call.
  // A call is a jump that saves a return address in ra; a return is jalr zero, 0(ra).
  _trackCall(ins, pc, target) {
    if (ins.rd === 1) {
      const name = (this.program && this.program.symbolize(target)) || hex32(target);
      this._setFrames(this.frames.concat([{ name, target, spAtCall: this.regs[2] >>> 0, ret: (pc + 4) >>> 0 }]));
    } else if (ins.rd === 0 && ins.name === 'jalr' && ins.rs1 === 1) {
      if (this.frames.length) this._setFrames(this.frames.slice(0, -1));
    } else if (ins.rd === 0 && ins.name === 'jalr' && ins.rs1 === 6 && this.frames.length) {
      // tail call (jalr zero, t1): the current frame is handed over to the new function.
      const top = this.frames[this.frames.length - 1];
      const name = (this.program && this.program.symbolize(target)) || hex32(target);
      this._setFrames(this.frames.slice(0, -1).concat([Object.assign({}, top, { name, target })]));
    }
  }

  // The pretend operating system.
  _ecall() {
    const svc = this.regs[17], a0 = this.regs[10];
    switch (svc) {
      case 1: this._print(String(a0)); break;
      case 11: this._print(String.fromCharCode(a0 & 0xff)); break;
      case 4: {
        let s = '';
        let addr = a0 >>> 0;
        for (let n = 0; ; n++, addr = (addr + 1) >>> 0) {
          if (!this._inRam(addr, 1)) throw new Trap(`ecall 4 (print string) read the string starting at a0 = ${hex32(a0)} and reached ${hex32(addr)}, where there is no memory. Is a0 the address of a string (la a0, label)? Does the string end with a NUL byte (.asciz)?`);
          if (n > 10000) throw new Trap(`ecall 4 (print string): no NUL byte in the 10,000 bytes after a0 = ${hex32(a0)}. Did you use .ascii where you meant .asciz?`);
          const c = this.mem[addr - this.ramBase];
          if (c === 0) break;
          s += String.fromCharCode(c);
        }
        this._print(s);
        break;
      }
      case 10: return { kind: 'exit', message: 'The program exited (ecall with a7 = 10).' };
      default:
        throw new Trap(`ecall with a7 = ${svc}: the pretend OS only knows a7 = 1 (print integer), 4 (print string), 11 (print character) and 10 (exit). Did you forget to set a7 before the ecall?`);
    }
    this.pc = (this.pc + 4) >>> 0;
    return null;
  }
}

// ===========================================================================
// Checks: did the program do what the lesson asked?
// ===========================================================================

/**
 * check = {regs: {a0: 55}, output: "55\n", mem: {"0x80001000": [1, 2, 3]}}.
 * Register values may be given signed or unsigned. mem keys may be addresses or labels.
 * Returns {pass, problems: [string]}.
 */
function runCheck(m, check) {
  const problems = [];
  if (!check) return { pass: true, problems };
  if (check.regs) {
    for (const [name, want] of Object.entries(check.regs)) {
      const n = name.toLowerCase();
      let got;
      if (n === 'pc') got = m.pc;
      else if (n in REG_NUM) got = m.regs[REG_NUM[n]];
      else { problems.push(`the check names an unknown register '${name}'`); continue; }
      if ((got >>> 0) !== (Number(want) >>> 0)) {
        problems.push(`${name} is ${got | 0} (${hex32(got)}), but should be ${Number(want) | 0} (${hex32(Number(want))})`);
      }
    }
  }
  if (check.output !== undefined && m.output !== check.output) {
    problems.push(`the output was ${JSON.stringify(m.output)}, but should be ${JSON.stringify(check.output)}`);
  }
  if (check.mem) {
    for (const [key, words] of Object.entries(check.mem)) {
      let base = /^(0x[0-9a-f]+|\d+)$/i.test(key) ? Number(key) : (m.program && m.program.symbols[key]);
      if (base === undefined) { problems.push(`the check names an unknown label '${key}'`); continue; }
      [].concat(words).forEach((want, k) => {
        const addr = (base + 4 * k) >>> 0;
        if (!m._inRam(addr, 4)) { problems.push(`${hex32(addr)} is not in RAM`); return; }
        const got = m._load(addr - m.ramBase, 4, false);
        if ((got >>> 0) !== (Number(want) >>> 0)) problems.push(`the word at ${hex32(addr)} is ${got | 0} (${hex32(got)}), but should be ${Number(want) | 0}`);
      });
    }
  }
  return { pass: problems.length === 0, problems };
}

function describeCheck(check) {
  if (!check) return '';
  const parts = [];
  const show = (v) => (Math.abs(Number(v)) >= 0x10000 ? hex32(Number(v)) : String(v));
  if (check.regs) for (const [k, v] of Object.entries(check.regs)) parts.push(`${k} = ${show(v)}`);
  if (check.output !== undefined) parts.push(`output ${JSON.stringify(check.output)}`);
  if (check.mem) for (const [k, v] of Object.entries(check.mem)) parts.push(`words at ${k} = [${[].concat(v).join(', ')}]`);
  return parts.join('; ');
}

// ===========================================================================
// 5. The widget
// ===========================================================================

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const span = (cls, text) => `<span class="rvsim-t-${cls}">${esc(text)}</span>`;

// Lightweight syntax highlighting for one line. The output text is character for
// character the same as the input, so it can sit exactly under the textarea.
const HL_RE = /("(?:[^"\\]|\\.)*"?)|('(?:[^'\\]|\\.)*'?)|(%(?:hi|lo)\b)|([A-Za-z_.$][\w.$]*|\d+[bf](?![\w.$])|\d+(?=\s*:))(\s*:)?|(0[xX][0-9a-fA-F]+|0[bB][01]+|\d+)|(\s+)|([\s\S])/g;
function highlightLine(line) {
  const code = stripComment(line);
  const comment = line.slice(code.length);
  let out = '', seenMn = false, m;
  HL_RE.lastIndex = 0;
  while ((m = HL_RE.exec(code))) {
    if (m[1] !== undefined) out += span('str', m[0]);
    else if (m[2] !== undefined) out += span('num', m[0]);
    else if (m[3] !== undefined) out += span('dir', m[0]);
    else if (m[4] !== undefined) {
      const word = m[4], colon = m[5] || '';
      if (colon && !seenMn) out += span('lbl', word) + esc(colon);
      else if (!seenMn) { seenMn = true; out += span(word[0] === '.' ? 'dir' : 'mn', word) + esc(colon); }
      else out += span(word.toLowerCase() in REG_NUM ? 'reg' : 'sym', word) + esc(colon);
    }
    else if (m[6] !== undefined) out += span('num', m[0]);
    else out += esc(m[0]);
  }
  if (comment) out += span('cmt', comment);
  return out;
}

// Remove the indentation an HTML author used around the <script> contents.
function dedent(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)[0].length));
  return lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0)).join('\n') + '\n';
}

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
}

const parseNum = (s) => (s === undefined || s === null || s === '' ? undefined : Number(s));
const storage = {
  get(k) { try { return root.localStorage ? root.localStorage.getItem(k) : null; } catch (e) { return null; } },
  set(k, v) { try { root.localStorage && root.localStorage.setItem(k, v); } catch (e) { /* storage may be blocked; edits just aren't kept */ } },
  del(k) { try { root.localStorage && root.localStorage.removeItem(k); } catch (e) { /* ignore */ } },
};

const FRAME_COLOURS = ['#e0894a', '#6fa8dc', '#b48ead', '#6cc58a', '#e3b35b', '#5fb3b3'];
const LINE_H = 20; // px; the editor, gutter and listing all use this line height
let autoId = 0;
let activeWidget = null;

class Widget {
  constructor(el, opts = {}) {
    this.el = el;
    const ds = el.dataset;
    this.id = opts.id || ds.id || ('rvsim-auto-' + (++autoId));
    const script = el.querySelector('script[type="text/plain"]');
    this.original = opts.source !== undefined ? dedent(opts.source) : dedent(script ? script.textContent : el.textContent || '');
    this.check = opts.check !== undefined ? opts.check : null;
    this.checkError = null;
    if (this.check === null && ds.check) {
      try { this.check = JSON.parse(ds.check); } catch (e) { this.checkError = `data-check is not valid JSON: ${e.message}`; }
    }
    this.show = new Set((opts.show || ds.show || 'regs,stack,output').split(',').map((s) => s.trim()).filter(Boolean));
    this.layout = {
      memSize: opts.memSize || parseNum(ds.mem) || 65536,
      ramBase: opts.ramBase !== undefined ? opts.ramBase : parseNum(ds.ramBase),
      dataBase: opts.dataBase !== undefined ? opts.dataBase : parseNum(ds.dataBase),
    };
    if (this.layout.ramBase === undefined) this.layout.ramBase = 0x80000000;
    this.maxSteps = opts.maxSteps || parseNum(ds.maxSteps) || 100000;
    this.uart = !!opts.uart || ds.uart !== undefined;
    this.storeKey = 'cinderos.rvsim.' + this.id;
    const saved = storage.get(this.storeKey);
    this.source = saved !== null ? saved : this.original;

    this.machine = new Machine({ memSize: this.layout.memSize, ramBase: this.layout.ramBase, maxSteps: this.maxSteps });
    this.machine.uart = this.uart;
    this.prog = null;
    this.dirty = true;           // source changed since the last assemble
    this.breakLines = new Set(); // source line numbers with a breakpoint
    this.prevRegs = new Int32Array(32);
    this.flashMem = new Set();
    this.notice = null;          // a one-off message for the output panel
    this.pause = null;           // why Run last paused (breakpoint / step cap)
    this.checkResult = null;
    this.memAddr = null;
    this.memView = 'word';

    this.build();
    this.assemble(true);
    this.render();
  }

  // ---- DOM construction ----------------------------------------------------

  build() {
    const el = this.el;
    el.textContent = '';
    el.classList.add('rvsim-mounted');
    el.setAttribute('data-rvsim-mounted', '');

    const btn = (cls, label, key, title, fn) =>
      h('button', { type: 'button', class: 'rvsim-btn ' + cls, title, onclick: fn }, label, key ? h('kbd', null, key) : null);

    this.tabEdit = h('button', { type: 'button', class: 'rvsim-tab', onclick: () => this.setTab('edit') }, 'Edit');
    this.tabList = h('button', { type: 'button', class: 'rvsim-tab', onclick: () => { if (this.ensureAssembled()) this.setTab('list'); } }, 'Listing');
    this.btnStep = btn('rvsim-step', 'Step', 'n', 'Run one instruction (n or F10)', () => this.doStep());
    this.btnBack = btn('rvsim-back', 'Back', 'b', 'Undo one instruction (b or Shift+F10)', () => this.doBack());
    this.btnRun = btn('rvsim-run', 'Run', 'F5', 'Run until the program exits or reaches a breakpoint (F5)', () => this.doRun());
    this.btnReset = btn('rvsim-reset', 'Reset', null, 'Start again from the first instruction', () => this.doReset());
    this.status = h('span', { class: 'rvsim-status', 'aria-live': 'polite' });
    this.btnRestore = h('button', { type: 'button', class: 'rvsim-btn rvsim-restore', title: 'Throw away your edits and go back to the original program', onclick: () => this.restore() }, 'Restore original');

    el.append(h('div', { class: 'rvsim-bar' },
      h('div', { class: 'rvsim-tabs' }, this.tabEdit, this.tabList),
      h('div', { class: 'rvsim-btns' }, this.btnStep, this.btnBack, this.btnRun, this.btnReset),
      this.status,
      this.btnRestore));

    if (this.check || this.checkError) {
      this.goal = h('div', { class: 'rvsim-goal' });
      el.append(this.goal);
    }

    const panels = h('div', { class: 'rvsim-panels' });
    el.append(panels);
    const panel = (cls, title, hint, ...body) => {
      const p = h('section', { class: 'rvsim-panel ' + cls },
        h('header', { class: 'rvsim-ph' }, h('span', { class: 'rvsim-pt' }, title), hint ? h('span', { class: 'rvsim-phint' }, hint) : null),
        h('div', { class: 'rvsim-pb' }, ...body));
      panels.append(p);
      return p;
    };

    // Code: editor and listing share one space; the tabs switch between them.
    this.gutter = h('div', { class: 'rvsim-gutter', 'aria-hidden': 'true' });
    this.hl = h('pre', { class: 'rvsim-hl', 'aria-hidden': 'true' });
    this.ta = h('textarea', { class: 'rvsim-ta', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', wrap: 'off', 'aria-label': 'Assembly source' });
    this.ta.value = this.source;
    this.editor = h('div', { class: 'rvsim-editor' }, this.gutter, h('div', { class: 'rvsim-editwrap' }, this.hl, this.ta));
    this.listing = h('div', { class: 'rvsim-listing', role: 'list' });
    this.errBox = h('div', { class: 'rvsim-errors' });
    this.decodeBox = h('div', { class: 'rvsim-decode', hidden: true });
    this.codeHint = h('span', { class: 'rvsim-phint' });
    this.codePanel = panel('rvsim-p-code', 'Code', null, this.editor, this.listing, this.errBox, this.decodeBox);
    this.codePanel.querySelector('.rvsim-ph').append(this.codeHint);

    this.ta.addEventListener('input', () => this.onEdit());
    this.ta.addEventListener('scroll', () => this.syncScroll());
    this.ta.addEventListener('keydown', (e) => this.onEditorKey(e));

    if (this.show.has('stack')) {
      this.stackBox = h('div', { class: 'rvsim-stack' });
      this.stackHead = h('div', { class: 'rvsim-stack-head' });
      panel('rvsim-p-stack', 'Stack', 'higher addresses at the top: the stack grows down', this.stackHead, this.stackBox);
    }
    if (this.show.has('regs')) {
      this.pcLine = h('div', { class: 'rvsim-pcline' });
      this.regGrid = h('div', { class: 'rvsim-regs' });
      this.regCells = [];
      for (let i = 0; i < 32; i++) {
        const cell = h('div', { class: 'rvsim-reg rvsim-k-' + regKind(i), title: regRole(i) },
          h('span', { class: 'rvsim-rn' }, i === 8 ? 's0/fp' : ABI_NAMES[i]),
          h('span', { class: 'rvsim-rx' }, 'x' + i),
          h('span', { class: 'rvsim-rh' }),
          h('span', { class: 'rvsim-rd' }));
        this.regCells.push(cell);
        this.regGrid.append(cell);
      }
      const legend = h('div', { class: 'rvsim-legend' },
        h('span', { class: 'rvsim-k-arg' }, 'a: arguments / results'),
        h('span', { class: 'rvsim-k-saved' }, 's: callee-saved'),
        h('span', { class: 'rvsim-k-temp' }, 't: temporaries (caller-saved)'),
        h('span', { class: 'rvsim-k-special' }, 'special'),
        h('span', { class: 'rvsim-muted' }, 'hover a register for its role'));
      panel('rvsim-p-regs', 'Registers', null, this.pcLine, this.regGrid, legend);
    }
    if (this.show.has('output')) {
      this.consoleEl = h('pre', { class: 'rvsim-console' });
      this.stopEl = h('div', { class: 'rvsim-stop' });
      this.checkEl = h('div', { class: 'rvsim-checkres' });
      const help = h('details', { class: 'rvsim-ecalls' },
        h('summary', null, 'ecall: a pretend operating system'),
        h('p', null, 'A real program asks the operating system for help with ', h('code', null, 'ecall'),
          '. Here a pretend OS answers, looking at a7 to see what you want. Later in this course you write the real one: the trap handler and system calls of your own kernel.'),
        h('table', null,
          h('tr', null, h('td', null, h('code', null, 'a7 = 1')), h('td', null, 'print a0 as a signed integer')),
          h('tr', null, h('td', null, h('code', null, 'a7 = 4')), h('td', null, 'print the NUL-terminated string at address a0')),
          h('tr', null, h('td', null, h('code', null, 'a7 = 11')), h('td', null, 'print a0 as a character')),
          h('tr', null, h('td', null, h('code', null, 'a7 = 10')), h('td', null, 'exit'))));
      panel('rvsim-p-out', 'Output', null, this.consoleEl, this.stopEl, this.checkEl, help);
    }
    if (this.show.has('memory')) {
      this.memInput = h('input', { class: 'rvsim-meminput', type: 'text', 'aria-label': 'Address or label', spellcheck: 'false' });
      this.memInput.addEventListener('change', () => {
        const v = this.memInput.value.trim();
        const sym = this.prog && this.prog.symbols[v];
        const n = sym !== undefined ? sym : Number(v);
        if (Number.isFinite(n)) this.memAddr = ((n >>> 0) & ~15) >>> 0; // >>> 0: JS bitwise results are signed
        this.renderMemory();
      });
      this.memSel = h('select', { class: 'rvsim-memsel', 'aria-label': 'View' },
        h('option', { value: 'word' }, 'words'), h('option', { value: 'byte' }, 'bytes'));
      this.memSel.addEventListener('change', () => { this.memView = this.memSel.value; this.renderMemory(); });
      const move = (d) => () => { this.memAddr = ((this.memAddr || 0) + d) >>> 0; this.renderMemory(); };
      this.memBox = h('div', { class: 'rvsim-mem' });
      panel('rvsim-p-mem', 'Memory', null,
        h('div', { class: 'rvsim-memctl' }, h('label', null, 'from ', this.memInput), this.memSel,
          h('button', { type: 'button', class: 'rvsim-btn rvsim-small', title: 'Earlier addresses', onclick: move(-128) }, '▲'),
          h('button', { type: 'button', class: 'rvsim-btn rvsim-small', title: 'Later addresses', onclick: move(128) }, '▼')),
        this.memBox);
    }

    // Remember which widget the learner is using, for the keyboard shortcuts.
    el.addEventListener('pointerdown', () => { activeWidget = this; });
    el.addEventListener('focusin', () => { activeWidget = this; });

    this.setTab('edit');
    this.renderEditor();
  }

  // ---- Editing ---------------------------------------------------------------

  onEdit() {
    this.source = this.ta.value;
    this.dirty = true;
    this.renderEditor();
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      if (this.source === this.original) storage.del(this.storeKey); else storage.set(this.storeKey, this.source);
      this.assemble(false); // live error marks; does not touch the running machine
      this.renderErrors();
      this.renderEditor();
    }, 350);
    this.renderStatus();
  }

  onEditorKey(e) {
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const ta = this.ta;
      if (e.shiftKey) {
        // Remove up to 4 spaces before the cursor's line.
        const start = ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1;
        const n = /^ {0,4}/.exec(ta.value.slice(start))[0].length;
        if (n) { ta.setSelectionRange(start, start + n); insertText(ta, ''); }
      } else {
        const col = ta.selectionStart - (ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1);
        insertText(ta, ' '.repeat(4 - (col % 4)));
      }
      this.onEdit();
    } else if (e.key === 'Escape') {
      ta_blur(this.ta);
    }
  }

  syncScroll() {
    this.hl.scrollTop = this.ta.scrollTop;
    this.hl.scrollLeft = this.ta.scrollLeft;
    this.gutter.scrollTop = this.ta.scrollTop;
  }

  restore() {
    if (this.source === this.original) return;
    if (!this.restoreArmed) {
      this.restoreArmed = true;
      this.btnRestore.textContent = 'Really discard your edits?';
      setTimeout(() => { this.restoreArmed = false; this.renderStatus(); }, 3000);
      return;
    }
    this.restoreArmed = false;
    this.ta.value = this.original;
    this.source = this.original;
    storage.del(this.storeKey);
    this.dirty = true;
    this.assemble(true);
    this.setTab('edit');
    this.render();
  }

  // ---- Assembling and running ----------------------------------------------

  // Assemble the current source. If reset, load it into the machine and start over.
  assemble(reset) {
    const prog = assemble(this.source, this.layout);
    this.lastAsm = prog;
    if (!reset) return prog.ok;
    this.dirty = false;
    if (!prog.ok) { this.prog = null; this.renderErrors(); return false; }
    this.prog = prog;
    this.machine.load(prog);
    this.prevRegs = Int32Array.from(this.machine.regs);
    this.flashMem = new Set();
    this.checkResult = null;
    this.pause = null;
    this.el && this.el.classList && this.el.classList.remove('rvsim-passed');
    this.breakAddrs = new Set();
    for (const ln of this.breakLines) { const L = prog.lines[ln - 1]; if (L && L.instrs.length) this.breakAddrs.add(L.instrs[0].addr); else this.breakLines.delete(ln); }
    if (this.memAddr === null) this.memAddr = (prog.dataSize ? prog.dataBase : prog.stackTop - 128) >>> 0;
    this.buildListing();
    this.renderErrors();
    return true;
  }

  // Before Step/Run: if the source changed, assemble it again and start over.
  ensureAssembled() {
    if (!this.dirty && this.prog) return true;
    const wasRunning = this.prog && this.machine.steps > 0;
    const ok = this.assemble(true);
    if (!ok) { this.setTab('edit'); this.render(); return false; }
    if (wasRunning) this.notice = 'The source changed, so it was assembled again and the program restarted from the top.';
    return true;
  }

  before() {
    this.el.classList.remove('rvsim-passed');
    this.prevRegs = Int32Array.from(this.machine.regs);
    this.pause = null;
    this.notice = null;
  }

  doStep() {
    if (!this.ensureAssembled()) return;
    this.setTab('list');
    if (this.machine.halted) { this.render(); return; }
    this.before();
    this.machine.step();
    this.flashMem = this.memWrites(this.machine.lastChange);
    this.afterRun();
  }

  doBack() {
    if (!this.prog || !this.machine.canBack) return;
    this.setTab('list');
    this.before();
    this.flashMem = this.memWrites(this.machine.lastChange);
    this.machine.back();
    this.checkResult = null;
    this.render();
  }

  doRun() {
    if (!this.ensureAssembled()) return;
    this.setTab('list');
    if (this.machine.halted) { this.render(); return; }
    this.before();
    const r = this.machine.run({ breakpoints: this.breakAddrs, maxSteps: this.maxSteps });
    if (r.kind === 'breakpoint') {
      const rec = this.prog.byAddr.get(this.machine.pc);
      this.pause = { kind: r.kind, message: `Paused at the breakpoint on line ${rec ? rec.line : '?'} (${hex32(this.machine.pc)}), before that instruction runs. Step or Run to go on.` };
    } else if (r.kind === 'cap') this.pause = r;
    this.flashMem = this.memWrites(this.machine.lastChange);
    this.afterRun();
  }

  doReset() {
    if (this.dirty) { if (!this.ensureAssembled()) return; }
    else if (this.prog) {
      this.machine.reset();
      this.prevRegs = Int32Array.from(this.machine.regs);
      this.flashMem = new Set();
      this.checkResult = null;
      this.pause = null;
      this.notice = null;
      this.el.classList.remove('rvsim-passed');
    }
    this.render();
  }

  memWrites(d) {
    const s = new Set();
    if (d) for (let i = 0; i < d.mem.length; i += 2) s.add(d.mem[i]);
    return s;
  }

  // After the program stops: check it, and tell the course if it passed.
  afterRun() {
    const m = this.machine;
    if (m.halted && this.check && (m.stop.kind === 'exit' || m.stop.kind === 'ebreak')) {
      this.checkResult = runCheck(m, this.check);
      this.el.classList.toggle('rvsim-passed', this.checkResult.pass);
      if (this.checkResult.pass) {
        this.el.dispatchEvent(new CustomEvent('rvsim:pass', { detail: { id: this.id }, bubbles: true }));
      }
    }
    this.render();
  }

  setTab(tab) {
    this.tab = tab;
    this.tabEdit.classList.toggle('rvsim-on', tab === 'edit');
    this.tabList.classList.toggle('rvsim-on', tab === 'list');
    this.tabEdit.setAttribute('aria-pressed', String(tab === 'edit'));
    this.tabList.setAttribute('aria-pressed', String(tab === 'list'));
    this.editor.hidden = tab !== 'edit';
    this.listing.hidden = tab !== 'list';
    if (tab !== 'list') this.decodeBox.hidden = true;
    if (this.codeHint) {
      this.codeHint.textContent = tab === 'edit'
        ? 'Tab indents. Step or Run assembles your code.'
        : 'click a line number for a breakpoint; click an encoding to see its bits';
    }
    if (tab === 'list') this.renderListingCursor(true);
  }

  // ---- Rendering ---------------------------------------------------------------

  render() {
    this.renderStatus();
    this.renderListingCursor(true);
    this.renderRegs();
    this.renderStack();
    this.renderMemory();
    this.renderOutput();
  }

  renderStatus() {
    const m = this.machine;
    const edited = this.source !== this.original;
    this.btnRestore.hidden = !edited;
    if (!this.restoreArmed) this.btnRestore.textContent = 'Restore original';
    this.btnBack.disabled = !this.prog || this.dirty || !m.canBack;
    this.btnStep.disabled = this.btnRun.disabled = !!(this.prog && !this.dirty && m.halted);
    let s;
    if (this.dirty && this.prog && m.steps) s = 'edited: Step or Run will assemble again and restart';
    else if (!this.prog) s = this.lastAsm && !this.lastAsm.ok ? 'fix the errors to run' : '';
    else {
      const where = this.prog.symbolize(m.pc);
      s = `step ${m.steps.toLocaleString('en-GB')} · pc ${hex32(m.pc)}${where ? ' (' + where + ')' : ''}`;
      if (m.halted) s += m.stop.kind === 'error' ? ' · stopped' : ' · finished';
    }
    this.status.textContent = s;
    if (this.goal) {
      this.goal.textContent = '';
      if (this.checkError) this.goal.append(h('span', { class: 'rvsim-bad' }, this.checkError));
      else {
        const r = this.checkResult;
        this.goal.append(
          h('span', { class: 'rvsim-goal-mark ' + (r ? (r.pass ? 'rvsim-good' : 'rvsim-bad') : '') }, r ? (r.pass ? '✓' : '✗') : '○'),
          h('span', null, (r && r.pass ? 'Check passed: ' : 'Goal: when the program finishes, ') + describeCheck(this.check)));
      }
    }
  }

  renderEditor() {
    const lines = this.source.split('\n');
    const errLines = new Map();
    const asm = this.lastAsm;
    if (asm && !asm.ok) for (const e of asm.errors) if (e.line > 0 && !errLines.has(e.line)) errLines.set(e.line, e.message);
    this.hl.innerHTML = lines.map((l) => highlightLine(l)).join('\n') + '\n ';
    this.gutter.innerHTML = lines.map((_, i) => errLines.has(i + 1)
      ? `<div class="rvsim-gerr" title="${esc(errLines.get(i + 1))}">${i + 1}</div>` : `<div>${i + 1}</div>`).join('');
    // The editor and the listing get the same height, so switching tabs doesn't jump.
    const rows = Math.min(26, Math.max(10, lines.length + 1));
    this.codePanel.style.setProperty('--rvsim-code-h', (rows * LINE_H + 16) + 'px');
    this.syncScroll();
  }

  renderErrors() {
    const asm = this.lastAsm;
    this.errBox.textContent = '';
    if (!asm || asm.ok) { this.errBox.hidden = true; return; }
    this.errBox.hidden = false;
    this.errBox.append(h('div', { class: 'rvsim-errhead' }, asm.errors.length === 1 ? 'The assembler found a problem:' : `The assembler found ${asm.errors.length} problems:`));
    for (const e of asm.errors.slice(0, 12)) {
      this.errBox.append(h('div', { class: 'rvsim-err' }, e.line ? h('b', null, `line ${e.line}: `) : null, e.message));
    }
  }

  // The listing: one row per source line, plus one row per real instruction a
  // pseudo-instruction expanded into.
  buildListing() {
    const p = this.prog;
    this.listing.textContent = '';
    this.rowByAddr = new Map();
    this.lineRows = new Map();
    const frag = document.createDocumentFragment();
    const mkRow = (cls, lineNo, addr, enc, srcHtml) => {
      const row = h('div', { class: 'rvsim-lrow ' + cls, role: 'listitem' });
      const ln = h('span', { class: 'rvsim-lln' }, lineNo ? String(lineNo) : '');
      const ad = h('span', { class: 'rvsim-laddr' }, addr === null ? '' : (addr >>> 0).toString(16).padStart(8, '0'));
      const src = h('span', { class: 'rvsim-lsrc', html: srcHtml });
      row.append(ln, ad, enc || h('span', { class: 'rvsim-lenc' }), src);
      frag.append(row);
      return row;
    };
    const encBtn = (r) => h('button', { type: 'button', class: 'rvsim-lenc rvsim-encbtn', title: 'Show the bit fields of this instruction',
      onclick: () => this.showDecode(r) }, r.word.toString(16).padStart(8, '0'));
    for (const L of p.lines) {
      const srcHtml = highlightLine(L.text) || '&nbsp;';
      let first;
      if (L.instrs.length === 1 && !L.instrs[0].pseudo) {
        first = mkRow('rvsim-lins', L.lineNo, L.instrs[0].addr, encBtn(L.instrs[0]), srcHtml);
        this.rowByAddr.set(L.instrs[0].addr, first);
      } else if (L.instrs.length) {
        first = mkRow('rvsim-lpseudo', L.lineNo, null, null,
          srcHtml + ` <span class="rvsim-badge" title="${esc(PSEUDO[L.instrs[0].pseudo] ? L.instrs[0].pseudo + ' is a pseudo-instruction: ' + PSEUDO[L.instrs[0].pseudo].expands : 'shorthand for the real instruction below')}">pseudo → ${L.instrs.length}</span>`);
        for (const r of L.instrs) {
          const row = mkRow('rvsim-lins rvsim-lexp', null, r.addr, encBtn(r),
            '<span class="rvsim-arrow">↳</span> ' + highlightLine(disasm(decode(r.word), r.addr, p.symbolize)));
          this.rowByAddr.set(r.addr, row);
        }
      } else if (L.data) {
        const b = L.data.bytes;
        const preview = Array.from(b.slice(0, 4), hex8).join(' ') + (b.length > 4 ? ' …' : '');
        first = mkRow('rvsim-ldata', L.lineNo, L.data.addr, h('span', { class: 'rvsim-lenc rvsim-lbytes', title: `${b.length} byte${b.length === 1 ? '' : 's'}: ${Array.from(b.slice(0, 64), hex8).join(' ')}${b.length > 64 ? ' …' : ''}` }, preview), srcHtml);
      } else {
        first = mkRow('rvsim-lplain', L.lineNo, null, null, srcHtml);
      }
      this.lineRows.set(L.lineNo, first);
      if (L.instrs.length) {
        const ln = first.querySelector('.rvsim-lln');
        ln.classList.add('rvsim-bpable');
        ln.title = 'Click to set or clear a breakpoint: Run pauses here';
        ln.addEventListener('click', () => this.toggleBreak(L.lineNo));
        if (this.breakLines.has(L.lineNo)) first.classList.add('rvsim-bp');
      }
    }
    this.listing.append(frag);
    this.curRow = null;
  }

  toggleBreak(lineNo) {
    const L = this.prog.lines[lineNo - 1];
    const addr = L.instrs[0].addr;
    if (this.breakLines.has(lineNo)) { this.breakLines.delete(lineNo); this.breakAddrs.delete(addr); }
    else { this.breakLines.add(lineNo); this.breakAddrs.add(addr); }
    this.lineRows.get(lineNo).classList.toggle('rvsim-bp', this.breakLines.has(lineNo));
  }

  renderListingCursor(scroll) {
    if (!this.prog || !this.rowByAddr) return;
    if (this.curRow) this.curRow.classList.remove('rvsim-cur', 'rvsim-cur-err');
    const row = this.rowByAddr.get(this.machine.pc >>> 0);
    this.curRow = row || null;
    if (!row) return;
    row.classList.add('rvsim-cur');
    if (this.machine.halted && this.machine.stop.kind === 'error') row.classList.add('rvsim-cur-err');
    if (scroll && !this.listing.hidden) scrollWithin(this.listing, row);
  }

  showDecode(r) {
    const d = decode(r.word);
    const box = this.decodeBox;
    box.hidden = false;
    box.textContent = '';
    const layout = FIELD_LAYOUT[d.fmt];
    const bits = r.word.toString(2).padStart(32, '0');
    const field = (hi, lo) => bits.slice(31 - hi, 32 - lo);
    const close = h('button', { type: 'button', class: 'rvsim-btn rvsim-small', title: 'Close', onclick: () => { box.hidden = true; } }, '×');
    box.append(h('div', { class: 'rvsim-dhead' },
      h('span', null, h('b', null, disasm(d, r.addr, this.prog.symbolize)), `  at ${hex32(r.addr)}  =  ${hex32(r.word)}  `,
        h('span', { class: 'rvsim-muted' }, FORMAT_NAMES[d.fmt] || '')),
      close));
    if (!layout) return;
    box.append(h('div', { class: 'rvsim-bits' }, layout.map(([name, hi, lo, cls]) =>
      h('span', { class: 'rvsim-bf rvsim-c-' + cls, title: `${name}: bits ${hi}..${lo}` },
        h('span', { class: 'rvsim-bfbits' }, field(hi, lo)),
        h('span', { class: 'rvsim-bfname' }, name)))));
    const meaning = (name, cls, v) => {
      if (cls === 'op') return OPCODE_NAMES[d.op] || '';
      if (cls === 'rd' || cls === 'rs1' || cls === 'rs2') return `x${v} = ${ABI_NAMES[v]}`;
      if (cls === 'f3' || cls === 'f7') return name === 'funct12' ? `${d.name}` : `with the opcode, selects ${d.name}`;
      return '';
    };
    const tbl = h('table', { class: 'rvsim-dtable' }, h('tr', null, h('th', null, 'field'), h('th', null, 'bits'), h('th', null, 'binary'), h('th', null, 'value'), h('th', null, 'meaning')));
    for (const [name, hi, lo, cls] of layout) {
      const b = field(hi, lo), v = parseInt(b, 2);
      tbl.append(h('tr', null, h('td', { class: 'rvsim-c-' + cls }, name), h('td', null, hi === lo ? String(hi) : `${hi}..${lo}`),
        h('td', { class: 'rvsim-mono' }, b), h('td', null, String(v)), h('td', null, meaning(name, cls, v))));
    }
    box.append(tbl);
    // Explain the immediate, especially the scrambled branch and jump ones.
    let note = '';
    const tgt = (a) => { const s = this.prog.symbolize(a >>> 0); return hex32(a) + (s ? ` (${s})` : ''); };
    switch (d.fmt) {
      case 'I': note = `The 12-bit immediate is sign-extended: imm = ${d.imm}.`; break;
      case 'SH': note = `shamt = ${d.imm}: shift by ${d.imm} bits. funct7 tells srli (0000000) from srai (0100000).`; break;
      case 'S': note = `The immediate is split in two (bits 31..25 and 11..7) so that rs1 and rs2 stay in the same place as in R-type. Joined and sign-extended: offset = ${d.imm}.`; break;
      case 'B': note = `The offset's bits are scattered so the hardware can reuse wiring from S-type; bit 0 is always 0 (targets are even) so it is not stored. Put back together: offset = ${d.imm}, so the target is pc ${d.imm < 0 ? '-' : '+'} ${Math.abs(d.imm)} = ${tgt(r.addr + d.imm)}.`; break;
      case 'U': note = `The 20 bits become the UPPER 20 bits of the value: ${d.name === 'lui' ? 'rd' : 'rd = pc +'} ${hex32(d.imm)}${d.name === 'lui' ? '' : ` = ${hex32(r.addr + d.imm)}`}.`; break;
      case 'J': note = `The 20-bit offset is stored scrambled (bit 0 is always 0, so it is left out). Put back together: offset = ${d.imm}, so the target is ${tgt(r.addr + d.imm)}; rd gets the address of the next instruction, ${hex32(r.addr + 4)}.`; break;
      case 'SYS': note = d.name === 'ecall' ? 'ecall asks the operating system for a service; a7 says which one.' : 'ebreak stops the program for a debugger.'; break;
    }
    if (r.pseudo) note += ` This instruction came from the pseudo-instruction '${r.pseudo}' on line ${r.line}.`;
    if (note) box.append(h('p', { class: 'rvsim-dnote' }, note));
  }

  renderRegs() {
    if (!this.regCells) return;
    const m = this.machine;
    const where = this.prog && this.prog.symbolize(m.pc);
    this.pcLine.innerHTML = `<span class="rvsim-rn">pc</span> <span class="rvsim-rh">${hex32(m.pc)}</span> <span class="rvsim-muted">${where ? esc(where) : ''}</span>` +
      (this.prog && m.halted ? '' : (() => { const r = this.prog && this.prog.byAddr.get(m.pc); return r ? ` <span class="rvsim-next">next: ${esc(disasm(decode(r.word), r.addr, this.prog.symbolize))}</span>` : ''; })());
    for (let i = 0; i < 32; i++) {
      const v = m.regs[i];
      const cell = this.regCells[i];
      cell.children[2].textContent = hex32(v);
      cell.children[3].textContent = String(v);
      cell.classList.toggle('rvsim-changed', v !== this.prevRegs[i]);
      cell.classList.toggle('rvsim-zero', v === 0);
    }
  }

  // The stack panel: memory from the top of RAM down to a little below sp.
  renderStack() {
    if (!this.stackBox) return;
    const m = this.machine, p = this.prog;
    const top = m.stackTop;
    const sp = m.regs[2] >>> 0, fp = m.regs[8] >>> 0;
    const used = top - sp;
    this.stackHead.innerHTML = !p ? '' :
      (sp > top || sp < m.ramBase ? `<span class="rvsim-bad">sp = ${hex32(sp)} is outside RAM!</span>`
        : used === 0 ? `Empty: sp = ${hex32(sp)}, the top of RAM. Watch it move down as functions reserve space.`
          : `sp = ${hex32(sp)} · ${used} byte${used === 1 ? '' : 's'} in use · ${m.frames.length} call${m.frames.length === 1 ? '' : 's'} deep`);
    if (!p) { this.stackBox.innerHTML = ''; return; }

    // Which words to show: from the top down to 4 words below sp (at most 256 rows).
    const spIn = sp >= m.ramBase && sp <= top;
    const spWord = (sp & ~3) >>> 0;   // >>> 0 because JS bitwise results are signed
    let lo = spIn ? Math.max(m.ramBase, spWord - 16) : top - 64;
    let hi = Math.min(top, lo + 256 * 4);
    // The frames: the entry code's own, then one per active call.
    // Frame k owns the words from frames[k].spAtCall down to the next frame's spAtCall (or sp).
    const entryName = p.labelAt(p.entry) || 'start';
    const bounds = [{ name: entryName, hi: top, depth: 0 }];
    m.frames.forEach((f, k) => bounds.push({ name: f.name, hi: f.spAtCall, depth: k + 1, ret: f.ret }));
    bounds.forEach((b, k) => { b.lo = k + 1 < bounds.length ? bounds[k + 1].hi : sp; });
    const frameOf = (a) => { for (let k = bounds.length - 1; k >= 0; k--) if (a < bounds[k].hi && a >= bounds[k].lo) return bounds[k]; return null; };

    let html = '';
    if (hi < top) html += `<div class="rvsim-srow rvsim-smore"><span></span><span></span><span class="rvsim-muted">… ${(top - hi) / 4} more words above</span></div>`;
    else {
      html += `<div class="rvsim-srow rvsim-stop-row"><span class="rvsim-sframe"></span><span class="rvsim-sptr">${fp === top ? 'fp→' : ''}${sp === top ? ' sp→' : ''}</span>` +
        `<span class="rvsim-saddr">${(top >>> 0).toString(16).padStart(8, '0')}</span><span class="rvsim-snote rvsim-muted" style="grid-column: span 2">top of RAM: the stack grows down from here</span></div>`;
    }
    const tags = m.tags;
    let prevFrame = undefined;
    for (let a = hi - 4; a >= lo; a -= 4) {
      // Frames that own no words at all (a leaf function that needs no stack) get a thin marker.
      for (const b of bounds) {
        if (b.depth > 0 && b.hi === b.lo && b.hi === a + 4) {
          html += `<div class="rvsim-srow rvsim-sempty" style="--fc:${FRAME_COLOURS[b.depth % FRAME_COLOURS.length]}"><span class="rvsim-sframe rvsim-sfl">${esc(b.name)}</span>` +
            `<span></span><span class="rvsim-muted" style="grid-column: span 3">no stack frame (yet): ${esc(b.name)} has not reserved any stack space. A leaf function may never need to.</span></div>`;
        }
      }
      const off = a - m.ramBase;
      const v = m._load(off, 4, false) >>> 0;   // unsigned, so addresses compare properly
      const below = a < sp;
      const f = below ? null : frameOf(a);
      const first = f && f !== prevFrame;
      const last = f && (a - 4 < lo || frameOf(a - 4) !== f || a - 4 < sp);
      prevFrame = f;
      const ptr = (a === sp ? 'sp→' : '') + (a === fp && fp !== sp ? 'fp→' : a === fp ? ' fp' : '');
      let note = '';
      const tag = tags.get(off);
      if (!below && tag !== undefined) note += `<span class="rvsim-stag">saved ${esc(ABI_NAMES[tag])}</span> `;
      if (v !== 0 && p.inText(v) && v % 4 === 0) {
        const s = p.symbolize(v) || hex32(v);
        note += p.isReturnAddress(v) ? `return address → ${esc(s)}` : `code address → ${esc(s)}`;
      } else if (v !== 0 && p.inData(v)) note += `→ ${esc(p.symbolize(v))} (data)`;
      else if (v !== 0 && v >= sp && v <= top) note += '→ a stack address';
      else note += String(v | 0);
      const cls = ['rvsim-srow', below ? 'rvsim-sfree' : 'rvsim-sused', this.flashMem.has(off) || this.flashMem.has(off + 1) || this.flashMem.has(off + 2) || this.flashMem.has(off + 3) ? 'rvsim-flash' : '',
        first ? 'rvsim-sfirst' : '', last ? 'rvsim-slast' : '', a === sp ? 'rvsim-satsp' : ''].join(' ');
      const colour = f ? FRAME_COLOURS[f.depth % FRAME_COLOURS.length] : 'transparent';
      const label = first ? `<span class="rvsim-sfl" title="${f.depth ? 'frame of call number ' + f.depth + ': ' : ''}${esc(f.name)}">${esc(f.name)}</span>${f.depth ? ` <span class="rvsim-sfd">#${f.depth}</span>` : ''}` : '';
      const firstFree = below && a === spWord - 4;
      const freeLabel = firstFree ? '<span class="rvsim-muted">free ↓</span>' : '';
      html += `<div class="${cls}" style="--fc:${colour}"><span class="rvsim-sframe">${label || freeLabel}</span><span class="rvsim-sptr">${ptr}</span>` +
        `<span class="rvsim-saddr">${(a >>> 0).toString(16).padStart(8, '0')}</span><span class="rvsim-sval">${(v >>> 0).toString(16).padStart(8, '0')}</span>` +
        `<span class="rvsim-snote">${below ? '<span class="rvsim-muted">' + (firstFree ? 'below sp: free space' + (v ? ' (old values stay until overwritten)' : '') : '') + '</span>' : note}</span></div>`;
    }
    this.stackBox.innerHTML = html;
    // The rows end a few words below sp, so scrolling to the bottom shows sp and
    // as much of the tower of frames above it as fits.
    this.stackBox.scrollTop = this.stackBox.scrollHeight;
  }

  renderMemory() {
    if (!this.memBox) return;
    const m = this.machine;
    if (this.memAddr === null) this.memAddr = m.ramBase;
    const start = this.memAddr >>> 0;
    if (document.activeElement !== this.memInput) this.memInput.value = hex32(start);
    const rows = [];
    for (let r = 0; r < 8; r++) {
      const a = (start + r * 16) >>> 0;
      let cells = '', ascii = '';
      for (let i = 0; i < 16; i += this.memView === 'word' ? 4 : 1) {
        const addr = (a + i) >>> 0;
        const size = this.memView === 'word' ? 4 : 1;
        if (!m._inRam(addr, size)) { cells += `<span class="rvsim-mcell rvsim-muted">${size === 4 ? '--------' : '--'}</span>`; ascii += ' '; continue; }
        const off = addr - m.ramBase;
        let flash = false;
        for (let k = 0; k < size; k++) if (this.flashMem.has(off + k)) flash = true;
        const v = m._load(off, size, false);
        cells += `<span class="rvsim-mcell${flash ? ' rvsim-flash' : ''}${v === 0 ? ' rvsim-zero' : ''}">${size === 4 ? (v >>> 0).toString(16).padStart(8, '0') : hex8(v)}</span>`;
        if (size === 1) ascii += v >= 32 && v < 127 ? esc(String.fromCharCode(v)) : '.';
      }
      const lbl = this.prog ? (this.prog.labelList.filter((l) => l.addr >= a && l.addr < a + 16).map((l) => l.name).join(', ')) : '';
      rows.push(`<div class="rvsim-mrow"><span class="rvsim-maddr">${a.toString(16).padStart(8, '0')}</span><span class="rvsim-mcells rvsim-m${this.memView}">${cells}</span>` +
        (this.memView === 'byte' ? `<span class="rvsim-mascii">${ascii}</span>` : '') + `<span class="rvsim-mlbl">${esc(lbl)}</span></div>`);
    }
    this.memBox.innerHTML = rows.join('') + (this.memView === 'word' ? '<div class="rvsim-muted rvsim-mnote">Words are little-endian: the byte at the lowest address is the least significant.</div>' : '');
  }

  renderOutput() {
    if (!this.consoleEl) return;
    const m = this.machine;
    this.consoleEl.textContent = m.output;
    this.consoleEl.classList.toggle('rvsim-empty', !m.output);
    if (!m.output) this.consoleEl.textContent = 'The program has printed nothing yet.';
    this.stopEl.textContent = '';
    const msg = (cls, text) => this.stopEl.append(h('div', { class: 'rvsim-msg ' + cls }, text));
    if (this.notice) msg('rvsim-info', this.notice);
    if (!this.prog && this.lastAsm && !this.lastAsm.ok) msg('rvsim-bad', 'The program has assembler errors: see the Code panel.');
    if (m.halted) msg(m.stop.kind === 'error' ? 'rvsim-bad' : 'rvsim-good', `${m.stop.message} (after ${m.steps.toLocaleString('en-GB')} instruction${m.steps === 1 ? '' : 's'})`);
    else if (this.pause) msg(this.pause.kind === 'cap' ? 'rvsim-warn' : 'rvsim-info', this.pause.message);
    this.checkEl.textContent = '';
    const r = this.checkResult;
    if (r) {
      this.checkEl.className = 'rvsim-checkres ' + (r.pass ? 'rvsim-good' : 'rvsim-bad');
      this.checkEl.append(h('div', { class: 'rvsim-checkhead' }, r.pass ? '✓ Check passed' : '✗ Not yet'));
      for (const pr of r.problems) this.checkEl.append(h('div', null, pr));
    } else this.checkEl.className = 'rvsim-checkres';
  }
}

// Insert text at the cursor in a textarea, keeping the browser's undo history if possible.
function insertText(ta, text) {
  ta.focus();
  let ok = false;
  try { ok = document.execCommand && document.execCommand('insertText', false, text); } catch (e) { ok = false; }
  if (!ok) ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
}
function ta_blur(ta) { ta.blur(); }

// Scroll a container (not the page) so that row is visible.
function scrollWithin(container, row) {
  const c = container.getBoundingClientRect(), r = row.getBoundingClientRect();
  if (!c.height) return;
  const top = r.top - c.top + container.scrollTop;
  if (top < container.scrollTop + 8 || top + r.height > container.scrollTop + container.clientHeight - 8) {
    container.scrollTop = Math.max(0, top - container.clientHeight / 2 + r.height / 2);
  }
}

// ---- Keyboard shortcuts: they go to the widget the learner last clicked in.
function onKey(e) {
  const w = activeWidget;
  if (!w || !w.el.isConnected) return;
  const t = e.target;
  const typing = t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable);
  if (e.key === 'F10') { e.preventDefault(); if (e.shiftKey) w.doBack(); else w.doStep(); }
  else if (e.key === 'F5' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); w.doRun(); }
  else if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.key === 'n') { e.preventDefault(); w.doStep(); }
    else if (e.key === 'b') { e.preventDefault(); w.doBack(); }
  }
}

/** Turn an element into a simulator widget. opts may override any data-* attribute. */
function mount(el, opts) {
  if (el.__rvsim) return el.__rvsim;
  const w = new Widget(el, opts || {});
  el.__rvsim = w;
  return w;
}

function mountAll() {
  document.querySelectorAll('.rvsim:not([data-rvsim-mounted])').forEach((el) => {
    try { mount(el); }
    catch (e) {
      el.textContent = 'The simulator could not start: ' + e.message;
      if (root.console) console.error(e);
    }
  });
}

const api = { mount, assemble, Machine, decode, disasm, runCheck, highlightLine, PSEUDO, INSTR, ABI_NAMES, regRole, version: '1.0' };

if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (root) root.RVSim = api;

if (typeof document !== 'undefined') {
  document.addEventListener('keydown', onKey);
  document.addEventListener('pointerdown', (e) => {
    if (activeWidget && !activeWidget.el.contains(e.target)) activeWidget = null;
  }, true);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll);
  else mountAll();
}
})(typeof window !== 'undefined' ? window : globalThis);
