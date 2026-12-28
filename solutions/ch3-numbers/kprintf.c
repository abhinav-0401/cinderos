/* kprintf.c: formatted output, from nothing but uart_putc. */
#include <stdarg.h>
#include <stddef.h>   /* NULL */
#include "kprintf.h"
#include "uart.h"

/* Write the digits of value in base backwards, ending just before end.
   Return a pointer to the first digit. */
static char *format_unsigned(unsigned int value, unsigned int base, char *end)
{
    const char *digits = "0123456789abcdef";
    char *p = end;
    do {
        *--p = digits[value % base];   /* the lowest digit comes first */
        value /= base;
    } while (value != 0);              /* do-while, so 0 still gets one digit */
    return p;
}

/* Print prefix (like "-"), then the len bytes of body. */
static void emit_field(const char *prefix, const char *body, int len)
{
    int prefix_len = 0;
    while (prefix[prefix_len] != '\0')
        prefix_len++;

    for (int i = 0; i < prefix_len; i++)
        uart_putc(prefix[i]);
    for (int i = 0; i < len; i++)
        uart_putc(body[i]);
}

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

        char buf[16];                  /* 32 bits in base 8 or more, with room to spare */
        char *end = buf + sizeof buf;
        char *digits;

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
        case 'd': {
            int v = va_arg(ap, int);
            /* -INT_MIN doesn't fit in an int, but in unsigned arithmetic
               0u - (unsigned int)INT_MIN is exactly 2147483648. */
            unsigned int magnitude = v < 0 ? 0u - (unsigned int)v : (unsigned int)v;
            digits = format_unsigned(magnitude, 10, end);
            emit_field(v < 0 ? "-" : "", digits, end - digits);
            break;
        }
        case 'u':
            digits = format_unsigned(va_arg(ap, unsigned int), 10, end);
            emit_field("", digits, end - digits);
            break;
        case 'x':
            digits = format_unsigned(va_arg(ap, unsigned int), 16, end);
            emit_field("", digits, end - digits);
            break;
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
