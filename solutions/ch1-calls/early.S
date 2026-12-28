# early.S: the early console. It needs nothing but a UART.

    .text

    .globl puts
puts:                       # a0: the text, ending in a zero byte
    mv   t3, ra             # putc is about to overwrite it
    mv   t2, a0             # our place in the text: a0 has a new job
puts_loop:
    lbu  a0, 0(t2)
    beqz a0, puts_done
    call putc
    addi t2, t2, 1
    j    puts_loop
puts_done:
    mv   ra, t3
    ret

putc:                       # a0: the character
    li   t0, 0x10000000
putc_wait:
    lbu  t1, 5(t0)          # the UART's status
    andi t1, t1, 0x20       # room for another byte?
    beqz t1, putc_wait
    sb   a0, 0(t0)
    ret
