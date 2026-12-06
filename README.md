# NeutrinoLens — QNX SDP 8.0 Host Analysis Suite

[![License: MIT](https://img.shields.io/badge/License-MIT-cyan.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-teal.svg)](https://nodejs.org/)
[![Dependencies: 0](https://img.shields.io/badge/runtime%20deps-0-brightgreen.svg)](#)

**NeutrinoLens** is a cross-platform, zero-dependency host developer tool (Web Workbench + CLI + Companion QNX SDP 8.0 C Probe + Interactive 6-Module Codelab) built for **QNX Neutrino RTOS 8.0** workflows on Windows, macOS, and Linux.

- **Live Browser Workbench (GitHub Pages):** [https://xianshishiyitouzhu-blip.github.io/neutrinolens/](https://xianshishiyitouzhu-blip.github.io/neutrinolens/)
- **Interactive 6-Module QNX 8.0 Codelab:** [https://xianshishiyitouzhu-blip.github.io/neutrinolens/codelab.html](https://xianshishiyitouzhu-blip.github.io/neutrinolens/codelab.html) (Markdown edition: [`CODELAB.md`](./CODELAB.md))

> **Transparency note on sample fixtures:** Built-in presets in [`src/samples.js`](./src/samples.js) are **synthetic reference captures** adhering strictly to authentic QNX SDP 8.0 `traceprinter`, `mkifs`, and `slog2info` formats so judges and CI runners can evaluate every analyzer without target hardware. Drop in real `.txt`/`.build`/`.log` dumps exported from QNX 8.0 `traceprinter`, `mkifs`, and `slog2info` anytime — all browser processing executes 100% locally.

---

## Why NeutrinoLens?

Real-time debugging on QNX 8.0 typically splits across target-side captures (`tracelogger`, `slog2info`, `aps`), boot-image scripts (`mkifs` `.build`), security policies (`secpolcompile`), and heavy desktop IDEs. NeutrinoLens delivers an instant, scriptable, **CI-native host suite** with zero external npm dependencies:

1. **Kernel Trace (`traceprinter`) Analyzer** — Parses `t:0x... CPU:nn CLASS :SUBTYPE k:v` streams, draws an inline SVG **SMP Multi-Core Gantt Timeline**, computes hardware **IRQ latency percentiles (`p50`/`p95`/`p99`/`max`)**, correlates **`MsgSend` → `MsgReceive` → `MsgReply`** IPC round-trips, and automatically detects **Priority Inversion (`QNX-RT-001`)** across QNX 8.0's 256-level priority scale.
2. **`mkifs` `.build` Static Linter & Secpol Generator** — Audits OS boot images across **12 QNX 8.0 safety, security, and migration rules (`QNX-IFS-001..012`)**, including deprecated QNX 7.x `io-pkt*` → QNX 8.0 **`io-sock`** detection, `[module=aps]` wiring, `secpolpush` enforcement, world-writable permissions, debug daemon exposure, and duplicate payload paths. Emits a starter `secpolcompile` policy automatically.
3. **`slog2info` Parser & Cross-Artifact Correlator** — Parses standard month-date, ISO-8601, and relative `t:<N>us` `slog2info` output (`SHUTDOWN`..`DEBUG2`) and matches severe log records within `±windowUs` of kernel trace anomalies.
4. **Adaptive Partitioning Scheduler (APS) Budget Simulator** — Validates QNX 8.0 averaging window (`[8, 400] ms`), partition count (`<= 32`), and budget sums (`<= 100%`), simulates work-conserving slack redistribution vs. overload clamping against unpartitioned strict-priority scheduling, detects critical-budget bankruptcy (`BASIC`, `CANCEL_BUDGET`, `LOG_AND_CONTINUE`, `SYSTEM_REBOOT`), and generates `sched_aps` `.build` snippets.
5. **CI/CD Exports (SARIF 2.1.0 / Markdown / JSON)** — Produces GitHub Code Scanning–compatible **SARIF 2.1.0** with exact line numbers and remediation guidance.
6. **Interactive 6-Module Codelab** — Hands-on tutorial covering priority inversion, `tracelogger`, `mkifs` hardening, `secpol`, `slog2info`, APS, and CI automation.

---

## Evidence of QNX 8.0 Use

| QNX 8.0 Artifact / API | Where Implemented | Exact Functionality |
|---|---|---|
| `traceprinter` event stream (`t:0x... CPU:nn`) | [`src/trace-parser.js`](./src/trace-parser.js) | Parses `PROCESS`, `THREAD`, `COMM`, `KER_CALL`, `INT_ENTR`/`INT_EXIT`; detects `QNX-RT-001..004` |
| `mkifs` `.build` syntax & `io-sock` migration | [`src/ifs-linter.js`](./src/ifs-linter.js) | 12 rules (`QNX-IFS-001..012`) incl. `io-pkt*` → `io-sock`, `[module=aps]`, `procnto-smp-instr`, `ldqnx-64.so.2` |
| `secpolcompile` least-privilege policies | [`src/ifs-linter.js`](./src/ifs-linter.js), [`qnx-target/neutrinolens.secpol`](./qnx-target/neutrinolens.secpol) | Starter `begin_policy ... end_policy` generator (`on -T <type>`) + reference policy |
| `slog2info` structured log severities | [`src/slog2-parser.js`](./src/slog2-parser.js) | Parses `SHUTDOWN`/`CRITICAL`/`ERROR`/`WARNING`/`NOTICE`/`INFO`/`DEBUG1`/`DEBUG2` & aligns timestamps with trace anomalies |
| Adaptive Partitioning Scheduler (`sched_aps`) | [`src/aps-simulator.js`](./src/aps-simulator.js) | Window `[8,400] ms`, budget sum `<=100%`, max 32 partitions, slack donation, overload isolation, bankruptcy policies |
| `<sys/neutrino.h>`, `<sys/trace.h>`, `<sys/slog2.h>` | [`qnx-target/ipc_probe.c`](./qnx-target/ipc_probe.c) | Reproduces priority inversion (`ChannelCreate(_NTO_CHF_FIXED_PRIORITY)`) vs. default inheritance (`ChannelCreate(0)`) with `MsgSend`/`MsgReceive`/`MsgReply`, `TraceEvent`, `slog2f` |
| `qcc` cross-compilation (`x86_64` / `aarch64le`) | [`qnx-target/Makefile`](./qnx-target/Makefile), [`qnx-target/qnx8-qemu-x86_64.build`](./qnx-target/qnx8-qemu-x86_64.build) | Targets `gcc_ntox86_64` & `gcc_ntoaarch64le` plus a hardened QNX 8.0 QEMU reference buildfile (100/100 dev score) |

---

## Architecture

```
QNX 8.0 Target (Optional)                  Host Machine (Windows / macOS / Linux)
─────────────────────────                  ──────────────────────────────────────
ipc_probe.c (qcc x86_64/arm64)             bin/neutrinolens.mjs (Zero-Dep CLI)
  ├─ tracelogger -> traceprinter ──.         ├─ src/trace-parser.js  (Gantt, IPC, IRQ, RT-001..004)
  ├─ slog2info                  ───┼──>      ├─ src/ifs-linter.js    (IFS-001..012 + secpol gen)
  ├─ mkifs .build + .secpol     ───'         ├─ src/slog2-parser.js  (Log parse + trace correlation)
                                             ├─ src/aps-simulator.js (Work-conserving APS model)
                                             └─ src/exporters.js     (SARIF 2.1.0 / Markdown / JSON)
                                                       │
                                           server.mjs / GitHub Pages
                                             ├─ index.html   (5-Tab SVG Host Workbench)
                                             └─ codelab.html (Interactive 6-Module Codelab)
```

---

## Quick Start (Host — Windows / macOS / Linux)

Requires **Node.js >= 20** (zero `npm install` needed).

```bash
# Run syntax check, full automated test suite, and reference CLI demo
npm run check
npm test
npm run demo

# Launch the local static workbench server at http://127.0.0.1:3092/
npm start
```

### CLI Usage Examples

```bash
# Analyze a QNX 8.0 traceprinter dump and output SARIF 2.1.0
node bin/neutrinolens.mjs trace path/to/trace.txt --cycles-per-sec 1000000 --sarif > trace.sarif

# Audit a mkifs .build file in production profile
node bin/neutrinolens.mjs lint-ifs qnx-target/qnx8-qemu-x86_64.build --profile production

# Emit a starter secpolcompile security policy from a .build file
node bin/neutrinolens.mjs lint-ifs qnx-target/qnx8-qemu-x86_64.build --emit-secpol > starter.secpol

# Correlate slog2info logs with a kernel trace within +/- 2000 us
node bin/neutrinolens.mjs slog2 path/to/slog2.log --trace path/to/trace.txt --window-us 2000

# Simulate built-in APS scenarios (or pass a custom JSON config file)
node bin/neutrinolens.mjs aps adas-braking-overload
node bin/neutrinolens.mjs aps robotics-slack-sharing
node bin/neutrinolens.mjs aps critical-bankruptcy

# Generate a combined SARIF 2.1.0 or Markdown CI report
node bin/neutrinolens.mjs report --ifs qnx-target/qnx8-qemu-x86_64.build --aps adas-braking-overload --format sarif
node bin/neutrinolens.mjs report --ifs qnx-target/qnx8-qemu-x86_64.build --aps adas-braking-overload --format md
```

---

## Building the Companion QNX SDP 8.0 Target Probe (`qnx-target/`)

> Note: The host test suite does not require `qcc`. To cross-compile the companion probe for a real QNX 8.0 QEMU VM or Raspberry Pi 4 target, install QNX SDP 8.0 (free non-commercial license via QNX Everywhere), source `qnxsdp-env.sh`, and run:

```bash
cd qnx-target
make ARCH=x86_64      # outputs ipc_probe_x86_64 via qcc -Vgcc_ntox86_64
make ARCH=aarch64le   # outputs ipc_probe_aarch64le via qcc -Vgcc_ntoaarch64le
make secpol           # compiles neutrinolens.secpol -> secpol.bin
make ifs              # builds qnx8-qemu-x86_64.ifs via mkifs
```

---

## Rule Catalog

### Real-Time Trace Rules (`src/trace-parser.js`)
- **`QNX-RT-001` (`high`):** Priority Inversion — high-priority thread blocked (`THREPLY`/`THMUTEX`/`THSEND`/`MSG_REPLY_BLOCKED`) on a lower-priority holder while a medium-priority thread executes.
- **`QNX-RT-002` (`medium`):** High Hardware IRQ Latency — `INT_ENTR` → `INT_EXIT` duration `>= 250 µs`.
- **`QNX-RT-003` (`medium`/`high`):** Slow `MsgSend` → `MsgReply` IPC RTT — exceeds threshold (default `1,000 µs`; `high` at `>= 2,500 µs`).
- **`QNX-RT-004` (`info`):** Unreplied IPC — `SND_MESSAGE` without matching `REPLY_MESSAGE` at end of capture.

### `mkifs` `.build` Static Rules (`src/ifs-linter.js`)
- `QNX-IFS-001` Missing `[virtual=<arch>,...]` header directive
- `QNX-IFS-002` Missing `.bootstrap` section or `startup-*` loader
- `QNX-IFS-003` Missing `procnto-smp` / `procnto-smp-instr` invocation
- `QNX-IFS-004` Deprecated QNX 7.x `io-pkt*` stack referenced (migrate to `io-sock`)
- `QNX-IFS-005` `sched_aps` invoked without `[module=aps]` on `procnto-smp*`
- `QNX-IFS-006` Missing `secpolpush` enforcement or `secpol.bin` payload entry
- `QNX-IFS-007` World-writable IFS `[perms=0777]` / `0666` attribute
- `QNX-IFS-008` Debug/remote daemon (`qconn`/`telnetd`/`inetd`) launched at boot
- `QNX-IFS-009` Background daemon spawned without `on -T <type>` secpol confinement
- `QNX-IFS-010` Kernel instrumentation alignment (`procnto-smp-instr` vs. `procnto-smp` for dev/prod profile)
- `QNX-IFS-011` Duplicate destination file/symlink path in IFS payload
- `QNX-IFS-012` Missing `procmgr_symlink` for `/usr/lib/ldqnx-64.so.2`

---

## Repository Layout

```
neutrinolens/
├── .github/workflows/ci-and-pages.yml   # Node 22 CI + static GitHub Pages deploy
├── bin/neutrinolens.mjs                 # Zero-dependency CLI
├── qnx-target/
│   ├── ipc_probe.c                      # QNX SDP 8.0 IPC priority-inversion probe
│   ├── Makefile                         # qcc x86_64 / aarch64le + secpol + mkifs targets
│   ├── qnx8-qemu-x86_64.build           # Hardened QNX 8.0 QEMU reference buildfile
│   └── neutrinolens.secpol              # Least-privilege starter security policy
├── src/
│   ├── trace-parser.js                  # traceprinter parser + Gantt/IRQ/IPC/inversion engine
│   ├── ifs-linter.js                    # 12-rule mkifs .build linter + secpol generator
│   ├── slog2-parser.js                  # slog2info parser + trace correlator
│   ├── aps-simulator.js                 # APS budget validator & work-conserving simulator
│   ├── exporters.js                     # SARIF 2.1.0 & Markdown report exporters
│   ├── samples.js                       # Synthetic reference fixtures
│   └── app.js                           # Browser workbench controller & inline SVG charts
├── test/                                # Node.js native test runner suites
├── index.html                           # 5-tab browser workbench
├── codelab.html                         # Interactive 6-module QNX 8.0 Codelab
├── styles.css                           # Dark industrial oscilloscope theme
├── server.mjs                           # Hardened zero-dep local static server
├── CODELAB.md                           # Markdown edition of the 6-module Codelab
├── package.json
└── LICENSE                              # MIT License
```

## License

Released under the [MIT License](./LICENSE).
