/* kmain.c: the kernel's C code starts here. */
#include "kprintf.h"
#include "uart.h"

/* from kernel.ld and boot.S: only their addresses mean anything */
extern char _start[], __bss_start[], __bss_end[], __stack_top[];

void kmain(void)
{
    kprintf("CinderOS booted. Type and I will echo.\n");
    kprintf("kernel   %p..%p (%u bytes)\n", _start, __bss_end,
            (unsigned int)(__bss_end - _start));
    kprintf("bss      %p..%p\n", __bss_start, __bss_end);
    kprintf("stack    top at %p\n", __stack_top);

    for (;;) {
        int c = uart_getc();
        if (c < 0)
            continue;               /* nothing typed yet: ask again */
        if (c == '\r')
            uart_putc('\n');        /* Return sends '\r': start a new line */
        else
            uart_putc((char)c);
    }
}
