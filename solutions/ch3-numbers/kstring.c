/* kstring.c: the memory and string functions that C code expects to exist. */
#include "kstring.h"

void *memset(void *dst, int c, size_t n)
{
    unsigned char *d = dst;
    while (n > 0) {
        *d++ = (unsigned char)c;
        n--;
    }
    return dst;
}

void *memcpy(void *dst, const void *src, size_t n)
{
    unsigned char *d = dst;
    const unsigned char *s = src;
    while (n > 0) {
        *d++ = *s++;
        n--;
    }
    return dst;
}

void *memmove(void *dst, const void *src, size_t n)
{
    unsigned char *d = dst;
    const unsigned char *s = src;
    if (d < s) {
        /* going left: copy forwards */
        while (n > 0) {
            *d++ = *s++;
            n--;
        }
    } else if (d > s) {
        /* going right: copy backwards, from the last byte */
        d += n;
        s += n;
        while (n > 0) {
            *--d = *--s;
            n--;
        }
    }
    return dst;
}

int memcmp(const void *a, const void *b, size_t n)
{
    const unsigned char *p = a;
    const unsigned char *q = b;
    while (n > 0) {
        if (*p != *q)
            return *p - *q;   /* as unsigned bytes, as the C standard says */
        p++;
        q++;
        n--;
    }
    return 0;
}

size_t strlen(const char *s)
{
    size_t n = 0;
    while (s[n] != '\0')
        n++;
    return n;
}
