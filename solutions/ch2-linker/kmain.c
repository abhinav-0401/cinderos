/* kmain.c: the kernel's C code starts here. */

/* in early.S and report.c */
void puts(const char *text);
void report(const char *name, unsigned int value);

unsigned int starts;            /* how many times kmain has started */

void kmain(void)
{
    starts++;
    puts("CinderOS is running C.\n");
    report("starts", starts);
}
