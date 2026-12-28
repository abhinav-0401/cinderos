/* uart.c: a driver for the 16550 UART at 0x10000000 on QEMU's virt board. */
#include "uart.h"

#define UART_BASE 0x10000000UL

/* registers, as offsets from UART_BASE */
#define RBR 0   /* read: the byte that arrived */
#define THR 0   /* write: the byte to send */
#define LSR 5   /* line status */

/* bits in LSR */
#define LSR_DR   (1 << 0)   /* data ready: a byte has arrived */
#define LSR_THRE (1 << 5)   /* THR empty: room for a byte to send */

static volatile unsigned char *const uart = (volatile unsigned char *)UART_BASE;

void uart_putc(char c)
{
    if (c == '\n')
        uart_putc('\r');            /* a new line needs a return first */
    while ((uart[LSR] & LSR_THRE) == 0)
        ;                           /* wait for room */
    uart[THR] = (unsigned char)c;
}

void uart_puts(const char *s)
{
    while (*s)
        uart_putc(*s++);
}

int uart_getc(void)
{
    if ((uart[LSR] & LSR_DR) == 0)
        return -1;                  /* nothing has arrived */
    return uart[RBR];
}
