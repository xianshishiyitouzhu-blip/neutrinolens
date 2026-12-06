# NeutrinoLens Companion Target Makefile for QNX SDP 8.0
# Prerequisite: source ~/qnx800/qnxsdp-env.sh (or Windows qnxsdp-env.bat)
#
# Usage:
#   make ARCH=x86_64
#   make ARCH=aarch64le
#   make secpol
#   make ifs
#   make clean

ARCH ?= x86_64

ifeq ($(ARCH),x86_64)
  VARIANT := gcc_ntox86_64
else ifeq ($(ARCH),aarch64le)
  VARIANT := gcc_ntoaarch64le
else
  $(error Unsupported ARCH '$(ARCH)'. Use x86_64 or aarch64le)
endif

CC      := qcc
CFLAGS  := -V$(VARIANT) -O2 -Wall -Wextra -std=c11
LDFLAGS := -lslog2
OUT     := ipc_probe_$(ARCH)

.PHONY: all secpol ifs clean

all: $(OUT)

$(OUT): ipc_probe.c
	$(CC) $(CFLAGS) -o $@ $< $(LDFLAGS)

secpol: neutrinolens.secpol
	secpolcompile -i $< -o secpol.bin

ifs: $(OUT) secpol qnx8-qemu-x86_64.build
	cp -f ipc_probe_x86_64 ipc_probe
	mkifs -v qnx8-qemu-x86_64.build qnx8-qemu-x86_64.ifs

clean:
	rm -f ipc_probe ipc_probe_x86_64 ipc_probe_aarch64le secpol.bin qnx8-qemu-x86_64.ifs
