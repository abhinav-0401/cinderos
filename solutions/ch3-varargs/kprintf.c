/* kprintf.c: formatted output, from nothing but uart_putc. */
#include <stdarg.h>
#include <stddef.h>   /* NULL */
#include "kprintf.h"
#include "uart.h"

void kprintf(const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);

    for (const char *p = fmt; *p != '\0'; p++) {
        if (*p != '%') {
            uart_putc(*p);
            continue;
        }
        const char *start = p;         /* the '%', for unknown conversions */
        p++;

        switch (*p) {
        case 'c':
            uart_putc((char)va_arg(ap, int));   /* a char arrives as an int */
            break;
        case 's': {
            const char *s = va_arg(ap, const char *);
            if (s == NULL)
                s = "(null)";
            while (*s != '\0')
                uart_putc(*s++);
            break;
        }
        case '%':
            uart_putc('%');
            break;
        default:
            /* an unknown conversion: print it as it is, so the mistake shows */
            while (start <= p)
                uart_putc(*start++);
            break;
        }
    }

    va_end(ap);
}
