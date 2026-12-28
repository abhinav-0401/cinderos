#ifndef UART_H
#define UART_H

void uart_putc(char c);          /* send a byte ('\n' goes out as "\r\n") */
void uart_puts(const char *s);   /* send a string, up to its zero byte */
int  uart_getc(void);            /* the next byte that arrived, or -1 */

#endif
