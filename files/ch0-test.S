# ch0-test.S: the prebuilt test kernel for Chapter 0 (ch0-test.elf is built from this).
# You don't need to read it yet: Chapter 1 teaches every instruction in it,
# and Chapter 2 builds the same idea properly, in C.
# It prints one line through the UART at 0x10000000, then waits forever.

    .text
    .globl _start
_start:
    la    a0, message          # a0 = address of the first byte of the message
    li    t0, 0x10000000       # t0 = the UART's transmit register
next_byte:
    lbu   t1, 0(a0)            # t1 = the byte at a0
    beqz  t1, done             # a zero byte marks the end of the string
    sb    t1, 0(t0)            # send it
    addi  a0, a0, 1            # move to the next byte
    j     next_byte
done:
    j     done                 # wait forever

    .section .rodata
message:
    .asciz "Hello from 0x80000000: the prebuilt test kernel is running.\r\n"
