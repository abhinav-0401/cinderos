#!/usr/bin/env python3
"""tools/gen_isa.py: generate shelf/isa.html from the table below.

Every encoding, opcode and field value on the page comes from assembling the
examples with Homebrew's clang and disassembling them with llvm-objdump; nothing
is typed in by hand except the descriptions. Rerun after editing the table:

    python3 tools/gen_isa.py
"""
import html, os, re, subprocess, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LLVM = os.environ.get("LLVM", "/opt/homebrew/opt/llvm/bin")
FLAGS = ["--target=riscv32-unknown-elf", "-march=rv32ima_zicsr", "-mabi=ilp32", "-c"]

# name, group, format, syntax, what it does (HTML), [example lines]
I = []
def add(name, group, fmt, syn, what, *examples):
    I.append(dict(name=name, group=group, fmt=fmt, syn=syn, what=what, ex=list(examples)))

G_UP, G_JUMP, G_BR, G_LD, G_ST, G_ALUI, G_ALU, G_SYS, G_M, G_CSR, G_A, G_PS = (
    "Upper immediates", "Jumps", "Branches", "Loads", "Stores", "Arithmetic with an immediate",
    "Register–register arithmetic", "System", "Multiply and divide (M extension)",
    "Control and status registers (Zicsr)", "Atomics (A extension)", "Pseudo-instructions")

add("lui", G_UP, "U", "lui rd, imm20", "Load upper immediate: <code>rd = imm20 &lt;&lt; 12</code>. Sets the top 20 bits of <code>rd</code> and clears the low 12. Paired with <code>addi</code> to build any 32-bit constant (see <code>li</code>).", "lui t0, 0x10000")
add("auipc", G_UP, "U", "auipc rd, imm20", "Add upper immediate to pc: <code>rd = pc + (imm20 &lt;&lt; 12)</code>. The base of every pc-relative address: <code>la</code>, <code>call</code> and <code>tail</code> start with it. QEMU's reset ROM begins with <code>auipc t0, 0</code> to learn its own address.", "auipc t0, 0")
add("jal", G_JUMP, "J", "jal rd, offset", "Jump and link: <code>rd = pc + 4; pc = pc + offset</code>. The offset is a signed, even number within ±1 MiB. With <code>rd = ra</code> it's a call; with <code>rd = zero</code> it's a plain jump (<code>j</code>).", "jal ra, 16")
add("jalr", G_JUMP, "I", "jalr rd, offset(rs1)", "Jump and link register: <code>t = pc + 4; pc = (rs1 + offset) &amp; ~1; rd = t</code>. Jumps to an address held in a register, so it can reach anywhere and is how functions return (<code>ret</code>).", "jalr ra, 0(t0)")
for n, cond in [("beq", "rs1 == rs2"), ("bne", "rs1 != rs2"), ("blt", "rs1 &lt; rs2 (signed)"), ("bge", "rs1 ≥ rs2 (signed)"), ("bltu", "rs1 &lt; rs2 (unsigned)"), ("bgeu", "rs1 ≥ rs2 (unsigned)")]:
    add(n, G_BR, "B", f"{n} rs1, rs2, offset", f"Branch if <code>{cond}</code>: if true, <code>pc = pc + offset</code>, otherwise carry on. The offset is a signed, even number within ±4 KiB. Unsigned compares treat addresses above 0x80000000 correctly; signed ones would see them as negative.", f"{n} t0, t1, 16")
for n, what in [("lb", "Load a byte and sign-extend it to 32 bits (0x80 becomes 0xffffff80)."), ("lh", "Load a 16-bit halfword and sign-extend it."), ("lw", "Load a 32-bit word."), ("lbu", "Load a byte and zero-extend it (0x80 stays 0x00000080). The natural load for <code>unsigned char</code> and for device registers."), ("lhu", "Load a halfword and zero-extend it.")]:
    add(n, G_LD, "I", f"{n} rd, offset(rs1)", f"<code>rd = memory[rs1 + offset]</code>. {what} The offset is a signed 12-bit number (−2048 to 2047). Little-endian: the byte at the lowest address is the least significant.", f"{n} a0, 8(sp)")
for n, what in [("sb", "the low 8 bits of"), ("sh", "the low 16 bits of"), ("sw", "all 32 bits of")]:
    add(n, G_ST, "S", f"{n} rs2, offset(rs1)", f"<code>memory[rs1 + offset] = </code>{what} <code>rs2</code>. Note the order: the value comes first, the address second. The offset is split across two fields of the encoding so that <code>rs1</code> and <code>rs2</code> stay in the same bit positions as in every other format.", f"{n} ra, 12(sp)")
for n, what, ex in [("addi", "<code>rd = rs1 + imm</code>. The workhorse: also how <code>li</code>, <code>mv</code> and <code>nop</code> are made. No overflow detection: results wrap.", "addi a0, a0, 1"),
                    ("slti", "<code>rd = (rs1 &lt; imm) ? 1 : 0</code>, signed.", "slti a0, a1, 10"),
                    ("sltiu", "<code>rd = (rs1 &lt; imm) ? 1 : 0</code>, unsigned (the immediate is sign-extended first, then compared as unsigned). <code>sltiu rd, rs, 1</code> is <code>seqz</code>.", "sltiu a0, a1, 1"),
                    ("xori", "<code>rd = rs1 ^ imm</code>, bitwise exclusive or. With imm = −1, flips every bit: <code>not</code>.", "xori a0, a1, -1"),
                    ("ori", "<code>rd = rs1 | imm</code>, bitwise or: sets bits.", "ori a0, a1, 0x20"),
                    ("andi", "<code>rd = rs1 &amp; imm</code>, bitwise and: keeps only the bits set in imm. <code>andi a1, a1, 0x20</code> tests the UART's THRE bit.", "andi a1, a1, 0x20")]:
    add(n, G_ALUI, "I", f"{n} rd, rs1, imm", what + " The immediate is a signed 12-bit number, sign-extended to 32 bits.", ex)
for n, what, ex in [("slli", "Shift left logical: <code>rd = rs1 &lt;&lt; shamt</code>, filling with zeros. Multiplies by 2<sup>shamt</sup>.", "slli a0, a0, 2"),
                    ("srli", "Shift right logical: <code>rd = rs1 &gt;&gt; shamt</code>, filling with zeros (unsigned divide by 2<sup>shamt</sup>).", "srli a0, a0, 3"),
                    ("srai", "Shift right arithmetic: <code>rd = rs1 &gt;&gt; shamt</code>, filling with copies of the sign bit, so negative numbers stay negative.", "srai a0, a0, 3")]:
    add(n, G_ALUI, "I", f"{n} rd, rs1, shamt", what + " <code>shamt</code> is 0 to 31; the top bits of the immediate field tell <code>srli</code> and <code>srai</code> apart.", ex)
for n, what in [("add", "<code>rd = rs1 + rs2</code>. Wraps on overflow."), ("sub", "<code>rd = rs1 − rs2</code>. Same opcode and funct3 as <code>add</code>; bit 30 (in funct7) tells them apart."),
                ("sll", "<code>rd = rs1 &lt;&lt; (rs2 &amp; 31)</code>."), ("slt", "<code>rd = (rs1 &lt; rs2) ? 1 : 0</code>, signed."),
                ("sltu", "<code>rd = (rs1 &lt; rs2) ? 1 : 0</code>, unsigned. <code>sltu rd, zero, rs</code> is <code>snez</code>."),
                ("xor", "<code>rd = rs1 ^ rs2</code>."), ("srl", "<code>rd = rs1 &gt;&gt; (rs2 &amp; 31)</code>, logical."),
                ("sra", "<code>rd = rs1 &gt;&gt; (rs2 &amp; 31)</code>, arithmetic."), ("or", "<code>rd = rs1 | rs2</code>."), ("and", "<code>rd = rs1 &amp; rs2</code>.")]:
    add(n, G_ALU, "R", f"{n} rd, rs1, rs2", what, f"{n} a0, a1, a2")
add("fence", G_SYS, "I", "fence pred, succ", "Memory ordering: no memory access of the kinds in <code>pred</code> (r, w, i, o) after the fence may be seen by others before those before it. A compiler barrier stops the compiler reordering; <code>fence</code> stops the CPU. Needed when sharing memory with a device (Chapter 13).", "fence rw, rw")
add("ecall", G_SYS, "I", "ecall", "Environment call: raises an exception so that more-privileged code (the kernel, or in the stepper the simulator) handles a request. The calling convention for system calls puts the request number in <code>a7</code> and arguments in <code>a0</code> to <code>a5</code>.", "ecall")
add("ebreak", G_SYS, "I", "ebreak", "Raises a breakpoint exception: how debuggers stop a program.", "ebreak")
add("wfi", G_SYS, "I", "wfi", "Wait for interrupt: the hart may sleep until an interrupt is pending. It may also return early for no reason, so it always sits in a loop. Privileged (machine or supervisor mode).", "wfi")
add("mret", G_SYS, "I", "mret", "Return from a machine-mode trap: <code>pc = mepc</code>, and the privilege mode and interrupt-enable bit are restored from <code>mstatus</code>. Chapter 4.", "mret")
for n, what in [("mul", "<code>rd = (rs1 × rs2)</code>, low 32 bits. Same for signed and unsigned."),
                ("mulh", "High 32 bits of the 64-bit product, both operands signed."),
                ("mulhsu", "High 32 bits of the 64-bit product, rs1 signed, rs2 unsigned."),
                ("mulhu", "High 32 bits of the 64-bit product, both unsigned. Compilers use it to divide by constants: <code>x / 10</code> becomes a <code>mulhu</code> by 0xCCCCCCCD and a shift."),
                ("div", "<code>rd = rs1 / rs2</code>, signed, rounding towards zero. Dividing by zero gives −1 instead of trapping; INT_MIN / −1 gives INT_MIN."),
                ("divu", "<code>rd = rs1 / rs2</code>, unsigned. Dividing by zero gives 0xffffffff."),
                ("rem", "<code>rd = rs1 % rs2</code>, signed: the result has the sign of rs1. By zero: rs1."),
                ("remu", "<code>rd = rs1 % rs2</code>, unsigned. By zero: rs1.")]:
    add(n, G_M, "R", f"{n} rd, rs1, rs2", what + " Without the M extension (<code>-march=rv32i</code>) clang calls helper functions such as <code>__udivsi3</code> instead.", f"{n} a0, a1, a2")
for n, what in [("csrrw", "Atomically swap: <code>t = csr; csr = rs1; rd = t</code>. With <code>rd = zero</code> it's <code>csrw</code>."),
                ("csrrs", "Read and set bits: <code>t = csr; csr = t | rs1; rd = t</code>. With <code>rs1 = zero</code> nothing is set, so it's a plain read: <code>csrr</code>."),
                ("csrrc", "Read and clear bits: <code>t = csr; csr = t &amp; ~rs1; rd = t</code>.")]:
    add(n, G_CSR, "I", f"{n} rd, csr, rs1", what + " The CSR's 12-bit number sits in the immediate field.", f"{n} a0, mstatus, a1")
for n, what in [("csrrwi", "Like <code>csrrw</code>, but writes a 5-bit unsigned immediate (0 to 31) held in the rs1 field."),
                ("csrrsi", "Like <code>csrrs</code>, with a 5-bit immediate mask. <code>csrrsi zero, mstatus, 8</code> sets bit 3 (MIE: interrupts on)."),
                ("csrrci", "Like <code>csrrc</code>, with a 5-bit immediate mask.")]:
    add(n, G_CSR, "I", f"{n} rd, csr, uimm5", what, f"{n} a0, mstatus, 8")
add("lr.w", G_A, "R", "lr.w rd, (rs1)", "Load reserved: loads a word and places a reservation on its address. Half of an atomic read-modify-write; see <code>sc.w</code>.", "lr.w a0, (a1)")
add("sc.w", G_A, "R", "sc.w rd, rs2, (rs1)", "Store conditional: stores <code>rs2</code> only if the reservation from <code>lr.w</code> still holds (no other hart wrote there), and sets <code>rd</code> to 0 on success, non-zero on failure. Loop until it succeeds.", "sc.w a0, a2, (a1)")
add("amoadd.w", G_A, "R", "amoadd.w rd, rs2, (rs1)", "Atomic add: <code>rd = memory[rs1]; memory[rs1] += rs2</code>, as one indivisible step that no other hart can interrupt. The address must be 4-byte aligned, or it traps (we tested: misaligned <code>amoadd.w</code> on QEMU raised a misaligned-access exception, while a misaligned <code>lw</code> did not).", "amoadd.w a0, a2, (a1)")

def ps(name, syn, what, *examples):
    add(name, G_PS, "pseudo", syn, what, *examples)
ps("li", "li rd, imm32", "Load immediate: put any 32-bit constant in <code>rd</code>. The assembler picks the shortest sequence: one <code>addi</code> for −2048 to 2047, one <code>lui</code> when the low 12 bits are zero, otherwise <code>lui</code> + <code>addi</code> (adding 0x800 before taking the upper part, because <code>addi</code>'s immediate is signed). LLVM sometimes uses <code>addi</code> + <code>slli</code> instead, as for 2048.", "li a0, 5", "li a0, 2048", "li a0, 0x12345678", "li a0, 0x80000800")
ps("la", "la rd, symbol", "Load address: <code>rd</code> = the address of <code>symbol</code>, computed relative to <code>pc</code> with <code>auipc</code> + <code>addi</code>. When the symbol is in another file or section, both immediates are 0 in the object file, and relocations (<code>%pcrel_hi</code>, <code>%pcrel_lo</code>) tell the linker to fill them in. In this example the label is a few instructions further on in the same section, so the assembler filled them in itself.", "la a0, here")
ps("lla", "lla rd, symbol", "Load local address: the same <code>auipc</code> + <code>addi</code> as <code>la</code> in the code we build. (With position-independent code, <code>la</code> can instead load the address from a table; we never build that way.)", "lla a0, here")
ps("mv", "mv rd, rs", "Copy a register: <code>addi rd, rs, 0</code>.", "mv a0, a1")
ps("not", "not rd, rs", "Flip every bit: <code>xori rd, rs, -1</code>.", "not a0, a1")
ps("neg", "neg rd, rs", "Two's-complement negate: <code>sub rd, zero, rs</code>.", "neg a0, a1")
ps("nop", "nop", "Do nothing: <code>addi zero, zero, 0</code> (writes to <code>zero</code> are discarded).", "nop")
ps("j", "j offset", "Jump: <code>jal zero, offset</code> (the return address is thrown away).", "j 16")
ps("jr", "jr rs", "Jump to the address in a register: <code>jalr zero, 0(rs)</code>.", "jr t0")
ps("call", "call symbol", "Call a function anywhere in the 32-bit address space: <code>auipc ra, %pcrel_hi(symbol)</code> + <code>jalr ra, %pcrel_lo(…)(ra)</code>. The linker shortens it to one <code>jal</code> when the target is within ±1 MiB (relaxation).", "call here")
ps("tail", "tail symbol", "A call that doesn't come back here: <code>auipc t1</code> + <code>jalr zero, …(t1)</code>, so <code>ra</code> is untouched and the callee returns straight to our caller. Compilers use it when a function's last act is calling another.", "tail here")
ps("ret", "ret", "Return from a function: <code>jalr zero, 0(ra)</code>.", "ret")
for n, exp, ex in [("beqz", "beq rs, zero", "beqz t0, 16"), ("bnez", "bne rs, zero", "bnez t0, 16"), ("blez", "bge zero, rs", "blez t0, 16"),
                   ("bgez", "bge rs, zero", "bgez t0, 16"), ("bltz", "blt rs, zero", "bltz t0, 16"), ("bgtz", "blt zero, rs", "bgtz t0, 16")]:
    ps(n, f"{n} rs, offset", f"Compare with zero and branch: <code>{exp}, offset</code>.", ex)
for n, exp in [("bgt", "blt rt, rs"), ("ble", "bge rt, rs"), ("bgtu", "bltu rt, rs"), ("bleu", "bgeu rt, rs")]:
    ps(n, f"{n} rs, rt, offset", f"There's no hardware <code>{n}</code>: the assembler swaps the operands, <code>{exp}, offset</code>. (<code>a &gt; b</code> is <code>b &lt; a</code>.)", f"{n} t0, t1, 16")
ps("seqz", "seqz rd, rs", "<code>rd = (rs == 0)</code>: <code>sltiu rd, rs, 1</code> (only 0 is unsigned-less-than 1).", "seqz a0, a1")
ps("snez", "snez rd, rs", "<code>rd = (rs != 0)</code>: <code>sltu rd, zero, rs</code> (anything but 0 is unsigned-greater than 0).", "snez a0, a1")
ps("csrr", "csrr rd, csr", "Read a CSR: <code>csrrs rd, csr, zero</code>.", "csrr t0, mhartid")
ps("csrw", "csrw csr, rs", "Write a CSR: <code>csrrw zero, csr, rs</code>.", "csrw mtvec, t0")
ps("zext.b", "zext.b rd, rs", "Zero-extend the low byte: <code>andi rd, rs, 0xff</code>. Appears in compiled code that converts to <code>unsigned char</code>.", "zext.b a0, a1")

CSRS = [("mhartid", "Hart ID: which hart (core) is running, from 0. Read-only. <code>boot.S</code> parks every hart but 0."),
        ("mstatus", "Machine status: global interrupt enable (MIE, bit 3), the previous privilege mode (MPP), and more. Chapters 4 to 6."),
        ("mtvec", "Machine trap vector: the address the CPU jumps to on any trap. 0 at reset, which is why an early crash ends up fetching from address 0. Chapter 4."),
        ("mepc", "Machine exception pc: the address of the instruction that trapped. <code>mret</code> returns there."),
        ("mcause", "Why the trap happened: 2 illegal instruction, 5 load access fault, 7 store access fault, 8 ecall from user mode… The top bit is set for interrupts."),
        ("mtval", "Extra information about the trap: the bad address for an access fault, or the instruction bits for an illegal instruction.")]

def assemble(lines):
    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, "x.S")
        with open(src, "w") as f:
            f.write("    .text\n    .option norelax\n")
            for i, l in enumerate(lines):
                f.write(f"ex{i}:\n    {l}\n")
            f.write("here:\n    nop\n")
        obj = os.path.join(d, "x.o")
        subprocess.run([f"{LLVM}/clang", *FLAGS, "-o", obj, src], check=True)
        out = {}
        for mode, extra in (("alias", []), ("raw", ["-M", "no-aliases"])):
            dis = subprocess.run([f"{LLVM}/llvm-objdump", "-d", "--print-imm-hex", *extra, obj], capture_output=True, text=True, check=True).stdout
            cur = None
            for line in dis.splitlines():
                m = re.match(r"^[0-9a-f]+ <ex(\d+)>:", line)
                if m:
                    cur = int(m.group(1)); out.setdefault((mode, cur), []); continue
                if re.match(r"^[0-9a-f]+ <here>:", line):
                    cur = None; continue
                m = re.match(r"^\s*([0-9a-f]+):\s+([0-9a-f]{8})\s+(.*)$", line)
                if m and cur is not None:
                    addr = int(m.group(1), 16)
                    text = re.sub(r"\s+", " ", m.group(3).strip())
                    # Branch and jump targets print as absolute addresses in this scratch
                    # object; show them as offsets from the instruction instead.
                    text = re.sub(r"0x([0-9a-f]+) <ex\d+(\+0x[0-9a-f]+)?>",
                                  lambda t: f"pc{int(t.group(1), 16) - addr:+d}", text)
                    text = re.sub(r" <here>", "", text)
                    out[(mode, cur)].append((int(m.group(2), 16), text))
        return out

FIELDS = {
    "R": [("funct7", 31, 25), ("rs2", 24, 20), ("rs1", 19, 15), ("funct3", 14, 12), ("rd", 11, 7), ("opcode", 6, 0)],
    "I": [("imm[11:0]", 31, 20), ("rs1", 19, 15), ("funct3", 14, 12), ("rd", 11, 7), ("opcode", 6, 0)],
    "S": [("imm[11:5]", 31, 25), ("rs2", 24, 20), ("rs1", 19, 15), ("funct3", 14, 12), ("imm[4:0]", 11, 7), ("opcode", 6, 0)],
    "B": [("imm[12|10:5]", 31, 25), ("rs2", 24, 20), ("rs1", 19, 15), ("funct3", 14, 12), ("imm[4:1|11]", 11, 7), ("opcode", 6, 0)],
    "U": [("imm[31:12]", 31, 12), ("rd", 11, 7), ("opcode", 6, 0)],
    "J": [("imm[20|10:1|11|19:12]", 31, 12), ("rd", 11, 7), ("opcode", 6, 0)],
}
FMT_TEXT = {
    "R": "Register–register: two source registers, one destination. <code>funct7</code> and <code>funct3</code> pick the operation within the opcode.",
    "I": "Immediate: one source register and a signed 12-bit constant. Used for arithmetic with constants, loads, <code>jalr</code>, and system instructions (where the immediate holds a CSR number or a function code).",
    "S": "Store: two source registers (address base and value) and a 12-bit offset split in two, so register fields stay where they are in every format.",
    "B": "Branch: like S, but the 13-bit offset (always even, so bit 0 isn't stored) is scrambled across the fields so that hardware can reuse wires from other formats.",
    "U": "Upper immediate: a 20-bit constant for the top of a register, and a destination.",
    "J": "Jump: a 21-bit even offset (±1 MiB), scrambled like B, and a destination.",
}

def bits(v, hi, lo):
    return (v >> lo) & ((1 << (hi - lo + 1)) - 1)

def field_table(fmt, enc):
    cells = "".join(f'<div class="f"><small>{hi}–{lo}</small><b>{html.escape(n)}</b><i>{bits(enc, hi, lo):0{hi - lo + 1}b}</i></div>' if hi != lo else "" for n, hi, lo in FIELDS[fmt])
    cols = len(FIELDS[fmt])
    return f'<div class="enc" style="grid-template-columns: repeat({cols}, auto)">{cells}</div>'

def isa_id(n): return n.lower().replace(".", "-")

def main():
    lines = [ex for ins in I for ex in ins["ex"]]
    csr_lines = [f"csrr a0, {c}" for c, _ in CSRS]
    out = assemble(lines + csr_lines)
    k = 0
    groups = []
    for ins in I:
        ins["res"] = []
        for ex in ins["ex"]:
            ins["res"].append((ex, out[("alias", k)], out[("raw", k)])); k += 1
        if ins["group"] not in groups: groups.append(ins["group"])
    csr_nums = []
    for c, _ in CSRS:
        enc = out[("raw", k)][0][0]; k += 1
        csr_nums.append(enc >> 20)

    P = []
    P.append("""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>RISC-V instructions · CinderOS</title>
<link rel="icon" href="../assets/icon.svg">
<link rel="stylesheet" href="../assets/style.css">
</head>
<body data-root=".." data-lesson="shelf-isa">
<div class="layout">
<main class="lesson">
  <p class="eyebrow">The shelf</p>
  <h1>RISC-V instructions</h1>
  <p class="lede">Every instruction and pseudo-instruction the course uses, with its format, what it does, and a real example. The encodings and the field values below weren't typed in: <code>tools/gen_isa.py</code> assembled each example with clang 21.1.5 and read the result back with <code>llvm-objdump</code>. Pseudo-instructions show what the assembler really turned them into (<code>llvm-objdump -M no-aliases</code>).</p>
  <div class="callout shelfnote"><span class="label">How to read an entry</span><p><b>Syntax</b> uses <code>rd</code> for the destination register, <code>rs1</code>/<code>rs2</code> for sources, <code>imm</code> for a constant in the instruction. The example's 32-bit encoding is split into its fields, most significant bit first, each with its bit numbers and the bits themselves. RV32 means 32-bit registers; the extension letters (I, M, A, Zicsr) are explained in <a href="toolbox.html#march">the toolbox</a>.</p></div>
  <div class="isa-index">
""")
    for ins in I:
        P.append(f'    <a href="#{isa_id(ins["name"])}">{html.escape(ins["name"])}</a><br>\n')
    P.append('  </div>\n\n  <h2 id="formats">The six formats</h2>\n  <p>Every RV32 instruction is 32 bits, and every one has the opcode in bits 6–0. Where a field exists, it is always in the same place: <code>rd</code> in 11–7, <code>rs1</code> in 19–15, <code>rs2</code> in 24–20. That regularity is what lets a CPU start reading registers before it has finished working out what the instruction is.</p>\n')
    for f in "RISBUJ":
        cells = "".join(f'<div class="f"><small>{hi}–{lo}</small><b>{html.escape(n)}</b></div>' for n, hi, lo in FIELDS[f])
        P.append(f'  <h3 id="fmt-{f.lower()}">{f}-type</h3>\n  <p>{FMT_TEXT[f]}</p>\n  <div class="enc" style="grid-template-columns: repeat({len(FIELDS[f])}, auto)">{cells}</div>\n')
    for g in groups:
        P.append(f'\n  <h2 id="{re.sub(r"[^a-z]+", "-", g.lower()).strip("-")}">{html.escape(g)}</h2>\n')
        for ins in [x for x in I if x["group"] == g]:
            pseudo = ins["fmt"] == "pseudo"
            ext = "pseudo-instruction" if pseudo else {"M": "RV32M", "A": "RV32A", "C": "Zicsr"}.get(
                "M" if g == G_M else "A" if g == G_A else "C" if g == G_CSR else "", "RV32I" if ins["name"] not in ("wfi", "mret") else "privileged")
            fmt = '<span class="fmt pseudo">pseudo</span>' if pseudo else f'<a class="fmt" href="#fmt-{ins["fmt"].lower()}">{ins["fmt"]}-type</a>'
            P.append(f'  <div class="isa-entry" id="{isa_id(ins["name"])}">\n    <h3>{html.escape(ins["name"])} {fmt}<span class="ext">{ext}</span></h3>\n')
            P.append(f'    <p class="syn">{html.escape(ins["syn"])}</p>\n    <p>{ins["what"]}</p>\n')
            for ex, alias, raw in ins["res"]:
                if pseudo:
                    exp = "; ".join(t for _, t in raw)
                    encs = " ".join(f"0x{e:08x}" for e, _ in raw)
                    P.append(f'    <p>Example: <code>{html.escape(ex)}</code> → <code>{html.escape(exp)}</code> <span class="shelf-link">({len(raw)} instruction{"s" if len(raw) > 1 else ""}: {encs})</span></p>\n')
                else:
                    enc, text = raw[0]
                    P.append(f'    <p>Example: <code>{html.escape(ex)}</code> → <code>0x{enc:08x}</code> <span class="shelf-link">(opcode 0b{enc & 0x7f:07b}, funct3 {bits(enc, 14, 12)})</span></p>\n    {field_table(ins["fmt"], enc)}\n')
            P.append("  </div>\n")
    P.append('\n  <h2 id="csrs">Control and status registers used so far</h2>\n  <p>CSRs are a separate set of up to 4,096 registers, read and written only with the <a href="#csrrw">csr instructions</a>. Names starting with <code>m</code> belong to machine mode. The numbers come from the encodings of <code>csrr a0, name</code>.</p>\n')
    for (c, what), num in zip(CSRS, csr_nums):
        P.append(f'  <div class="isa-entry" id="csr-{c}">\n    <h3>{c} <span class="fmt">CSR 0x{num:03x}</span></h3>\n    <p>{what}</p>\n  </div>\n')
    P.append("""</main>
</div>
<script src="../assets/tutorial.js"></script>
</body>
</html>
""")
    with open(os.path.join(ROOT, "shelf", "isa.html"), "w") as f:
        f.write("".join(P))
    print(f"wrote shelf/isa.html: {len(I)} instructions, {len(CSRS)} CSRs")

if __name__ == "__main__":
    main()
