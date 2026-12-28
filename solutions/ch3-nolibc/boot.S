# boot.S: the first code of ours that the machine runs.

    .section .text.boot     # kernel.ld puts this first, at 0x80000000
    .globl _start

_start:
    csrr t0, mhartid        # which hart is this?
    bnez t0, park           # only hart 0 goes on

    la   sp, __stack_top    # the stack that kernel.ld sets aside

    la   t0, __bss_start    # zero .bss: C expects it
    la   t1, __bss_end
zero_bss:
    bgeu t0, t1, bss_done
    sw   zero, 0(t0)
    addi t0, t0, 4
    j    zero_bss
bss_done:

    call kmain              # kmain shouldn't return, but if it does...

park:                       # ...it comes here, like the other harts
    wfi                     # sleep until an interrupt (none are on yet)
    j    park
