/* report.c: a name and a number, through the early console. */

/* in early.S */
void puts(const char *text);
void putc(char c);
void puthex(unsigned int value);

void report(const char *name, unsigned int value)
{
    puts(name);
    puts(": ");
    puthex(value);
    putc('\n');
}
