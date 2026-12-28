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
