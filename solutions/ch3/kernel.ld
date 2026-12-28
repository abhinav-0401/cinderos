/* kernel.ld: where each part of the kernel goes in memory. */

ENTRY(_start)

SECTIONS
{
    . = 0x80000000;           /* the start of RAM, where the reset ROM jumps */

    .text : {
        *(.text.boot)         /* boot.S first, so _start is at 0x80000000 */
        *(.text .text.*)
    }

    .rodata : ALIGN(4) {
        *(.rodata .rodata.*)
    }

    .data : ALIGN(4) {
        *(.data .data.*)
    }

    .bss : ALIGN(4) {
        __bss_start = .;
        *(.bss .bss.*)
        . = ALIGN(4);
        __bss_end = .;
    }

    . = ALIGN(16);            /* sp must be a multiple of 16 */
    . = . + 16 * 1024;        /* 16 KiB for the stack */
    __stack_top = .;
}
