# Makefile for CinderOS. `make` builds kernel.elf, `make run` boots it.

# Homebrew's LLVM isn't on your PATH, so we give its folder.
LLVM    ?= /opt/homebrew/opt/llvm/bin
CC      := $(LLVM)/clang
OBJDUMP := $(LLVM)/llvm-objdump
QEMU    := qemu-system-riscv32

CFLAGS  := --target=riscv32-unknown-elf -march=rv32ima_zicsr -mabi=ilp32 \
           -ffreestanding -nostdlib -O2 -g -Wall -Wextra
LDFLAGS := -fuse-ld=lld -Wl,-T,kernel.ld

QEMUFLAGS := -machine virt -bios none -nographic -serial mon:stdio

# Every .S and .c file in this folder is part of the kernel.
SRCS    := $(wildcard *.S) $(wildcard *.c)
OBJS    := $(patsubst %.S,%.o,$(patsubst %.c,%.o,$(SRCS)))
HEADERS := $(wildcard *.h)

kernel.elf: $(OBJS) kernel.ld
	$(CC) $(CFLAGS) $(LDFLAGS) -o $@ $(OBJS)

%.o: %.c $(HEADERS)
	$(CC) $(CFLAGS) -c -o $@ $<

%.o: %.S
	$(CC) $(CFLAGS) -c -o $@ $<

run: kernel.elf
	$(QEMU) $(QEMUFLAGS) -kernel kernel.elf

dump: kernel.elf
	$(OBJDUMP) -d kernel.elf

clean:
	rm -f *.o kernel.elf

.PHONY: run dump clean
