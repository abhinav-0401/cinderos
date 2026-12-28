/* kmain.c: the kernel's C code starts here. */
#include "uart.h"

void kmain(void)
{
    uart_puts("CinderOS booted. Type and I will echo.\n");
}
