# boot.S: the first code of ours that the machine runs.

    .text
    .globl _start

_start:
    csrr t0, mhartid        # which hart is this?
    bnez t0, hang           # only hart 0 goes on

    li   sp, 0x80100000     # a stack, growing down from 1 MiB into RAM
    la   a0, hello
    call puts

hang:
    j    hang               # nobody to return to, so stay here

    .section .rodata
hello:
    .asciz "CinderOS is awake.\n"
