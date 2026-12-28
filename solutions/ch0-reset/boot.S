# boot.S: the first code of ours that the machine runs.

    .text
    .globl _start

_start:
    csrr t0, mhartid        # which hart is this?
    bnez t0, hang           # only hart 0 goes on

    li   t0, 0x10000000     # the serial port
    li   t1, 'X'
    sb   t1, 0(t0)          # a byte stored there gets sent

hang:
    j    hang               # nobody to return to, so stay here
