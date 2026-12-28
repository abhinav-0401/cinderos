/* kprintf.c: formatted output, from nothing but uart_putc. */
#include <stdarg.h>
#include <stdbool.h>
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

static void put_repeated(char c, int count)
{
    while (count-- > 0)
        uart_putc(c);
}

/* Print prefix (like "-" or "0x"), then the len bytes of body,
   padded to width characters. */
static void emit_field(const char *prefix, const char *body, int len,
                       int width, bool left, bool zero)
{
    int prefix_len = 0;
    while (prefix[prefix_len] != '\0')
        prefix_len++;

    int pad = width - prefix_len - len;

    if (!left && !zero)
        put_repeated(' ', pad);        /* spaces go first */
    for (int i = 0; i < prefix_len; i++)
        uart_putc(prefix[i]);
    if (!left && zero)
        put_repeated('0', pad);        /* zeros go after the sign or 0x */
    for (int i = 0; i < len; i++)
        uart_putc(body[i]);
    if (left)
        put_repeated(' ', pad);        /* with -, spaces go last */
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

        /* flags */
        bool left = false, zero = false;
        for (;; p++) {
            if (*p == '-')
                left = true;
            else if (*p == '0')
                zero = true;
            else
                break;
        }
        if (left)
            zero = false;              /* "%-05d" pads with spaces, on the right */

        /* width */
        int width = 0;
        while (*p >= '0' && *p <= '9') {
            width = width * 10 + (*p - '0');
            p++;
        }

        char buf[16];                  /* 32 bits in base 8 or more, with room to spare */
        char *end = buf + sizeof buf;
        char *digits;

        switch (*p) {
        case 'c': {
            char c = (char)va_arg(ap, int);   /* a char arrives as an int */
            emit_field("", &c, 1, width, left, false);
            break;
        }
        case 's': {
            const char *s = va_arg(ap, const char *);
            if (s == NULL)
                s = "(null)";
            int len = 0;
            while (s[len] != '\0')
                len++;
            emit_field("", s, len, width, left, false);
            break;
        }
        case 'd': {
            int v = va_arg(ap, int);
            /* -INT_MIN doesn't fit in an int, but in unsigned arithmetic
               0u - (unsigned int)INT_MIN is exactly 2147483648. */
            unsigned int magnitude = v < 0 ? 0u - (unsigned int)v : (unsigned int)v;
            digits = format_unsigned(magnitude, 10, end);
            emit_field(v < 0 ? "-" : "", digits, end - digits, width, left, zero);
            break;
        }
        case 'u':
            digits = format_unsigned(va_arg(ap, unsigned int), 10, end);
            emit_field("", digits, end - digits, width, left, zero);
            break;
        case 'x':
            digits = format_unsigned(va_arg(ap, unsigned int), 16, end);
            emit_field("", digits, end - digits, width, left, zero);
            break;
        case 'p': {
            /* always 0x and all 8 digits, so addresses line up */
            unsigned int v = (unsigned int)va_arg(ap, void *);
            digits = format_unsigned(v, 16, end);
            while (end - digits < 8)
                *--digits = '0';
            emit_field("0x", digits, end - digits, width, left, false);
            break;
        }
        case '%':
            uart_putc('%');
            break;
        case '\0':
            /* the format ended inside a conversion: print what we skipped */
            while (start < p)
                uart_putc(*start++);
            p--;                       /* so the for loop sees the '\0' and stops */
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
