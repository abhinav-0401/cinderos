/* kmain.c: the kernel's C code starts here. */

/* in early.S */
void puts(const char *text);

void kmain(void)
{
    puts("CinderOS is running C.\n");
}
