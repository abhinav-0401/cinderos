# early.S: the early console. It needs nothing but a UART.

    .text

    .globl puts
puts:                       # a0: the text, ending in a zero byte
    addi sp, sp, -16
    sw   ra, 12(sp)
    mv   t2, a0             # our place in the text: a0 has a new job
puts_loop:
    lbu  a0, 0(t2)
    beqz a0, puts_done
    call putc
    addi t2, t2, 1
    j    puts_loop
puts_done:
    lw   ra, 12(sp)
    addi sp, sp, 16
    ret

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
