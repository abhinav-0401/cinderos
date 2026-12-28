/* kmain.c: the kernel's C code starts here. */
#include "kprintf.h"
#include "uart.h"

void kmain(void)
{
    kprintf("CinderOS booted. Type and I will echo.\n");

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
