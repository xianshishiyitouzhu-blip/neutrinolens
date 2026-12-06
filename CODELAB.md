# QNX 8.0 Real-Time Diagnostics & Hardening Codelab

> **Interactive browser edition:** [https://xianshishiyitouzhu-blip.github.io/neutrinolens/codelab.html](https://xianshishiyitouzhu-blip.github.io/neutrinolens/codelab.html) (includes progress tracking, copyable commands, and checkpoint quizzes).
> **Estimated time:** 30–40 minutes · **Cost:** `$0` (runs locally on Windows, macOS, or Linux with Node.js >= 20; optional target compilation uses the free non-commercial QNX Everywhere SDP 8.0 license).

---

## Learning Objectives

By completing all 6 modules, you will be able to:
1. Explain QNX Neutrino 8.0 message-passing IPC (`MsgSend`/`MsgReceive`/`MsgReply`) and 256-level priority inheritance.
2. Reproduce and fix classic priority inversion using `ChannelCreate(0)` vs. `ChannelCreate(_NTO_CHF_FIXED_PRIORITY)`.
3. Capture `.kev` kernel traces with `tracelogger`, convert them with `traceprinter`, and diagnose SMP Gantt slices, IRQ latency percentiles, and IPC round-trip spikes in **NeutrinoLens**.
4. Audit QNX 8.0 `mkifs` `.build` OS images across 12 static rules (including QNX 7.x `io-pkt*` → QNX 8.0 `io-sock` migration) and generate least-privilege `secpolcompile` policies.
5. Correlate `slog2info` user-space logs with kernel anomalies and design work-conserving **Adaptive Partitioning Scheduler (APS)** budgets that protect safety threads under overload.
6. Emit **SARIF 2.1.0** diagnostics inside GitHub Actions for automated pull-request review.

---

## Module 1 — QNX 8.0 Microkernel & Environment Setup (5 min)

QNX Neutrino 8.0 runs device drivers, networking (`io-sock`), structured logging (`slogger2`), and applications as isolated user-space processes talking through synchronous kernel IPC (`MsgSend`, `MsgReceive`, `MsgReply`).

Verify your host toolchain and run the built-in synthetic reference demo:

```bash
node --version   # requires >= 20.0.0
npm run demo
```

Optional — if you have **QNX Everywhere SDP 8.0** installed on a Linux/macOS host, activate its environment variables:

```bash
source ~/qnx800/qnxsdp-env.sh
qcc -V
```

**Checkpoint:** QNX 8.0 replaced legacy QNX 7.x `io-pkt*` with the FreeBSD-based **`io-sock`** networking stack (`devs-*.so` / `mods-*.so` drivers).

---

## Module 2 — Reproducing Priority Inversion (6 min)

Unbounded priority inversion occurs when:
- A **high-priority** thread (`brake_ctrl`, prio `63`) blocks waiting for a reply from a **low-priority** server (`sensor_hub`, prio `12`), while
- A **medium-priority** unrelated thread (`camera_inf`, prio `32`) preempts the CPU and starves `sensor_hub`.

Passing `_NTO_CHF_FIXED_PRIORITY` to `ChannelCreate()` disables QNX 8.0's built-in IPC priority inheritance. Inspect [`qnx-target/ipc_probe.c`](./qnx-target/ipc_probe.c), which compares both modes and emits user trace events (`TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, ...)`) plus structured logs (`slog2f`).

Cross-compile with QNX SDP 8.0:

```bash
cd qnx-target
make ARCH=x86_64
make ARCH=aarch64le
```

Run both modes on a QNX 8.0 target or QEMU VM:

```bash
# Reproduce priority inversion (fixed priority channel)
./ipc_probe_x86_64 --fixed-prio --iterations 20

# Healthy mode (priority inheritance enabled via ChannelCreate(0))
./ipc_probe_x86_64 --iterations 20
```

---

## Module 3 — Capturing & Analyzing Kernel Traces (7 min)

On your QNX 8.0 target booted with the instrumented microkernel `procnto-smp-instr`:

```bash
tracelogger -s 3 -f /tmp/incident.kev
traceprinter -f /tmp/incident.kev > /tmp/incident.txt
```

Transfer `incident.txt` to your host machine and inspect it in **NeutrinoLens** (either the web workbench Tab 1 or the CLI):

```bash
node bin/neutrinolens.mjs trace ./incident.txt --slow-ipc-us 500
node bin/neutrinolens.mjs trace ./incident.txt --sarif > trace.sarif
```

Compare the two built-in synthetic reference captures in Tab 1:
- **ADAS Braking (`adasInversion`):** Flags **`QNX-RT-001`** (`brake_loop` prio `63` blocked on `hub_srv` prio `12` while `cam_infer` prio `32` executes on `CPU:00`), **`QNX-RT-002`** (`IRQ 42` latency `330 µs >= 250 µs`), and **`QNX-RT-003`** (`MsgSend` RTT `1,820 µs >= 1,000 µs`).
- **Robotics Servo (`healthyServo`):** Priority inheritance active (`imu_dispatch` executes at prio `60`), `140 µs` IPC RTT, `42 µs` IRQ latency, **`0` anomalies**.

> **Fix for `QNX-RT-002`:** Prefer `InterruptAttachEvent()` with a dedicated Interrupt Service Thread (IST) over long-running `InterruptAttach()` kernel ISRs.

---

## Module 4 — Hardening `mkifs` `.build` Images & `secpol` (7 min)

Lint the shipped hardened QNX 8.0 QEMU buildfile (`qnx-target/qnx8-qemu-x86_64.build`) and emit a starter security policy:

```bash
node bin/neutrinolens.mjs lint-ifs qnx-target/qnx8-qemu-x86_64.build --profile development
node bin/neutrinolens.mjs lint-ifs qnx-target/qnx8-qemu-x86_64.build --emit-secpol > starter.secpol
```

Key checks verified across `QNX-IFS-001` through `QNX-IFS-012`:
- `QNX-IFS-004`: Flags deprecated QNX 7.x `io-pkt*` references (migrate to `io-sock`).
- `QNX-IFS-005`: Ensures `[module=aps]` prefixes `procnto-smp*` whenever `sched_aps` is called.
- `QNX-IFS-006`: Checks `secpolpush` and ensures `secpol.bin` is packed into the IFS payload.
- `QNX-IFS-007` / `008` / `009`: Rejects world-writable `0777`/`0666` permissions, flags `qconn`/`telnetd`/`inetd`, and checks `on -T <type>` service confinement.
- `QNX-IFS-011` / `012`: Catches duplicate payload destinations and missing `/usr/lib/ldqnx-64.so.2` dynamic linker symlinks.

Compile the policy and build a bootable `.ifs` image with QNX SDP 8.0:

```bash
secpolcompile -i qnx-target/neutrinolens.secpol -o secpol.bin
mkifs -v qnx-target/qnx8-qemu-x86_64.build qnx8-qemu-x86_64.ifs
```

---

## Module 5 — Correlating `slog2info` & Designing APS Budgets (7 min)

Dump structured system logs on the target and check live APS partitions:

```bash
slog2info -b brake_ctrl > /tmp/slog2.log
aps show -l
```

Correlate logs against your kernel trace on the host:

```bash
node bin/neutrinolens.mjs slog2 ./slog2.log --trace ./incident.txt --window-us 2000
```

Simulate QNX 8.0's **work-conserving** Adaptive Partitioning Scheduler (APS) across all three reference scenarios:

```bash
node bin/neutrinolens.mjs aps adas-braking-overload
node bin/neutrinolens.mjs aps robotics-slack-sharing
node bin/neutrinolens.mjs aps critical-bankruptcy
```

Notice the two core APS invariants:
1. **Nominal load (`robotics-slack-sharing`):** Unused CPU from idle partitions is donated to demanding partitions by highest thread priority (`PathPlanner` jumps from `25%` budget to `54%` granted).
2. **Overload isolation (`adas-braking-overload`):** A runaway `CameraInf` demanding `95%` CPU is clamped so lower-priority `HMI_Diag` retains its guaranteed **`10%`** (instead of `0%` starvation under unpartitioned strict-priority scheduling).
3. **Critical-budget bankruptcy (`critical-bankruptcy`):** `InfusionCtrl` consuming `11 ms > 8 ms` critical budget triggers the configured bankruptcy policy (`CANCEL_BUDGET`, `BASIC`, `LOG_AND_CONTINUE`, or `SYSTEM_REBOOT`).

---

## Module 6 — Automating QNX Checks in GitHub Actions (5 min)

Generate combined **SARIF 2.1.0** and Markdown audit reports in CI without needing target hardware on every pull request:

```bash
node bin/neutrinolens.mjs report \
  --ifs qnx-target/qnx8-qemu-x86_64.build \
  --aps adas-braking-overload \
  --profile production \
  --format sarif > neutrinolens.sarif

node bin/neutrinolens.mjs report \
  --ifs qnx-target/qnx8-qemu-x86_64.build \
  --aps adas-braking-overload \
  --format md > neutrinolens-report.md
```

Add the upload step in `.github/workflows/`:

```yaml
- name: Upload NeutrinoLens SARIF
  uses: github/codeql-action/upload-sarif@v3
  with:
    sarif_file: neutrinolens.sarif
```

---

## Next Steps

- Open the live browser workbench: [`index.html`](./index.html)
- Try the interactive version with quizzes & saved progress: [`codelab.html`](./codelab.html)
- Review the companion target source: [`qnx-target/ipc_probe.c`](./qnx-target/ipc_probe.c)
