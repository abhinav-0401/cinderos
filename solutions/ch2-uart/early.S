# early.S: the early console. It needs nothing but a UART.

    .text

    .globl puts
puts:                       # a0: the text, ending in a zero byte
    addi sp, sp, -16
    sw   ra, 12(sp)
    sw   s0, 8(sp)
    mv   s0, a0             # our place in the text: a0 has a new job
puts_loop:
    lbu  a0, 0(s0)
    beqz a0, puts_done
    call putc
    addi s0, s0, 1
    j    puts_loop
puts_done:
    lw   s0, 8(sp)
    lw   ra, 12(sp)
    addi sp, sp, 16
    ret

    .globl putc
putc:                       # a0: the character
    addi sp, sp, -16        # take a frame
    sw   ra, 12(sp)
    li   t0, '\n'
    bne  a0, t0, putc_send
    li   a0, '\r'           # a new line needs a return first
    call putc
    li   a0, '\n'
putc_send:
    li   t0, 0x10000000
putc_wait:
    lbu  t1, 5(t0)          # the UART's status
    andi t1, t1, 0x20       # room for another byte?
    beqz t1, putc_wait
    sb   a0, 0(t0)
    lw   ra, 12(sp)
    addi sp, sp, 16         # give it back
    ret

    .globl puthex
puthex:                     # a0: the number
    addi sp, sp, -16
    sw   ra, 12(sp)
    sw   s0, 8(sp)
    sw   s1, 4(sp)
    mv   s0, a0             # the number
    li   s1, 28             # how far down to shift the next digit
puthex_digit:
    srl  a0, s0, s1
    andi a0, a0, 0xf        # four bits, one digit
    li   t2, 10
    blt  a0, t2, puthex_send
    addi a0, a0, 'a' - '0' - 10
puthex_send:
    addi a0, a0, '0'
    call putc
    addi s1, s1, -4
    bgez s1, puthex_digit
    lw   s1, 4(sp)
    lw   s0, 8(sp)
    lw   ra, 12(sp)
    addi sp, sp, 16
    ret
