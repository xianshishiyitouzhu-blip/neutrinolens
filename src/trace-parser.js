/**
 * QNX Neutrino 8.0 `traceprinter` Kernel Event Stream Parser & RTOS Analyzer.
 *
 * Parses standard `traceprinter -f trace.kev` text output lines:
 *   t:0x<cycles|us> CPU:<id> <CLASS> :<SUBTYPE> key:val ...
 * Supports:
 *   - PROCESS  (PROCCREATE_NAME, PROCDESTROY_NAME, PROCTHREAD_NAME)
 *   - THREAD   (THCREATE, THRUNNING, THREADY, THREPLY, THRECEIVE, THSEND, THCONDVAR, THMUTEX, THDEAD)
 *   - COMM     (SND_MESSAGE, REC_MESSAGE, REPLY_MESSAGE, SND_PULSE_EXE, REC_PULSE, SIGNAL)
 *   - KER_CALL / KER_EXIT (MSG_SENDV, MSG_RECEIVEV, MSG_REPLYV, SYNC_MUTEX_LOCK, etc.)
 *   - INT_ENTR / INT_EXIT (hardware IRQ latency analysis)
 *   - USREVENT / CONTROL / SYSTEM (incl. optional HEADER cycles_per_sec)
 *
 * Computes SMP per-core Gantt segments, per-thread CPU utilization, IRQ latency
 * percentiles (p50/p95/p99/max), MsgSend -> MsgReply IPC round-trips, and
 * detects Priority Inversion anomalies on QNX 8.0's 256-level priority scale (0..255).
 */

const LINE_RE =
  /^\s*t:(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\s+CPU:(\d+)\s+([A-Z0-9_]+)\s*:\s*([A-Za-z0-9_/-]+)(?:\s+(.*))?$/;

const KV_RE = /([A-Za-z_][A-Za-z0-9_]*):("([^"]*)"|(\S+))/g;

function parseTimestamp(raw) {
  if (raw.startsWith('0x') || raw.startsWith('0X')) {
    return Number(BigInt(raw));
  }
  return Number(raw);
}

function parseIntField(val) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (/^0x[0-9a-fA-F]+$/i.test(s)) return Number(BigInt(s));
  if (/^-?\d+$/.test(s)) return Number(s);
  return null;
}

export function percentile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1)
  );
  return sortedValues[idx];
}

/**
 * Parse raw QNX `traceprinter` text into normalized event records + header metadata.
 */
export function parseTraceprinter(text, options = {}) {
  const lines = String(text ?? '').split(/\r?\n/);
  const events = [];
  let cyclesPerSec = options.cyclesPerSec ?? 1_000_000; // Default 1 MHz (1 tick = 1 us) if not in header
  let skippedLines = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#') || line.startsWith('--')) continue;

    // Optional traceprinter header line e.g. "TRACE_CYCLES_PER_SEC::1000000" or "cycles_per_sec: 1000000000"
    const cpsMatch = line.match(/cycles_per_sec\s*(?:::|=|:)\s*(\d+)/i);
    if (cpsMatch) {
      const parsed = Number(cpsMatch[1]);
      if (Number.isFinite(parsed) && parsed > 0) cyclesPerSec = parsed;
      continue;
    }

    const m = line.match(LINE_RE);
    if (!m) {
      skippedLines += 1;
      continue;
    }

    const [, rawTs, cpuStr, evClass, rawSubtype, rest = ''] = m;
    const fields = {};
    KV_RE.lastIndex = 0;
    let fm;
    while ((fm = KV_RE.exec(rest)) !== null) {
      fields[fm[1]] = fm[3] !== undefined ? fm[3] : fm[4];
    }

    const [subtype, kerCallNum] = rawSubtype.split('/');
    const tsRaw = parseTimestamp(rawTs);
    events.push({
      lineNumber: i + 1,
      tsRaw,
      cpu: Number(cpuStr),
      eventClass: evClass,
      subtype,
      kerCallNum: kerCallNum !== undefined ? Number(kerCallNum) : null,
      fields,
    });
  }

  events.sort((a, b) => a.tsRaw - b.tsRaw || a.lineNumber - b.lineNumber);
  const t0 = events.length > 0 ? events[0].tsRaw : 0;
  const toUs = (raw) => Number((((raw - t0) / cyclesPerSec) * 1_000_000).toFixed(2));

  for (const ev of events) {
    ev.timeUs = toUs(ev.tsRaw);
  }

  return {
    cyclesPerSec,
    t0,
    skippedLines,
    events,
  };
}

/**
 * Perform full RTOS timing, IPC, IRQ, and Priority-Inversion analysis on a parsed
 * or raw QNX 8.0 `traceprinter` stream.
 */
export function analyzeTrace(input, options = {}) {
  const parsed = typeof input === 'string' ? parseTraceprinter(input, options) : input;
  const { events, cyclesPerSec, skippedLines } = parsed;

  const processNames = new Map([[1, 'procnto-smp-instr']]);
  const threadNames = new Map();
  const threadPriority = new Map(); // "pid:tid" -> latest priority (0..255)
  const threadState = new Map();    // "pid:tid" -> { state, sinceUs, cpu, blockedOn }
  const cpuCurrent = new Map();     // cpu -> { key, pid, tid, startUs, priority }
  const cpuSet = new Set();

  const segments = [];              // SMP Gantt chart slices
  const threadRuntimeUs = new Map();
  const kerCallCounts = new Map();

  // IRQ tracking: key `${cpu}:${irq}` -> startUs
  const openIrqs = new Map();
  const irqDurations = new Map();   // irq -> number[] (us)
  const irqSamples = [];

  // IPC tracking: rcvid -> { senderKey, serverPid, sendUs, recvUs }
  const openIpc = new Map();
  const ipcTransactions = [];
  const ipcEdges = new Map();       // `${fromPid}->${toPid}` -> { count, totalUs, maxUs }

  // Mutex / waiting tracking for Priority Inversion detection
  const blockedThreads = new Map(); // key -> { pid, tid, priority, sinceUs, reason, targetPid, rcvid }
  const anomalies = [];
  const seenInversions = new Set();

  const keyOf = (pid, tid) => `${pid}:${tid}`;
  const labelOf = (pid, tid) => {
    const k = keyOf(pid, tid);
    const pName = processNames.get(pid) || `pid_${pid}`;
    const shortP = pName.split('/').pop();
    const tName = threadNames.get(k);
    return tName ? `${shortP}/${tName}` : `${shortP}[${pid}:${tid}]`;
  };

  const closeCpuSlice = (cpu, endUs) => {
    const cur = cpuCurrent.get(cpu);
    if (!cur) return;
    const dur = Math.max(0, Number((endUs - cur.startUs).toFixed(2)));
    if (dur > 0) {
      segments.push({
        cpu,
        pid: cur.pid,
        tid: cur.tid,
        key: cur.key,
        label: labelOf(cur.pid, cur.tid),
        priority: cur.priority,
        startUs: cur.startUs,
        endUs,
        durationUs: dur,
      });
      threadRuntimeUs.set(cur.key, (threadRuntimeUs.get(cur.key) || 0) + dur);
    }
    cpuCurrent.delete(cpu);
  };

  for (const ev of events) {
    cpuSet.add(ev.cpu);
    const f = ev.fields;
    const pid = parseIntField(f.pid);
    const tid = parseIntField(f.tid) ?? 1;
    const prio = parseIntField(f.priority ?? f.prio);

    if (ev.eventClass === 'PROCESS' && (ev.subtype === 'PROCCREATE_NAME' || ev.subtype === 'PROC_NAME')) {
      if (pid !== null && f.name) processNames.set(pid, f.name);
      continue;
    }

    if (
      (ev.eventClass === 'THREAD' || ev.eventClass === 'PROCTHREAD') &&
      (ev.subtype === 'THNAME' || ev.subtype === 'PROCTHREAD_NAME')
    ) {
      if (pid !== null && f.name) threadNames.set(keyOf(pid, tid), f.name);
      if (pid !== null && prio !== null) threadPriority.set(keyOf(pid, tid), prio);
      continue;
    }

    if (ev.eventClass === 'THREAD' || ev.eventClass === 'PROCTHREAD') {
      if (pid === null) continue;
      const k = keyOf(pid, tid);
      if (f.name) threadNames.set(k, f.name);
      if (prio !== null) threadPriority.set(k, prio);
      const effectivePrio = threadPriority.get(k) ?? 10;

      if (ev.subtype === 'THRUNNING') {
        closeCpuSlice(ev.cpu, ev.timeUs);
        blockedThreads.delete(k);
        cpuCurrent.set(ev.cpu, { key: k, pid, tid, startUs: ev.timeUs, priority: effectivePrio });
        threadState.set(k, { state: 'RUNNING', sinceUs: ev.timeUs, cpu: ev.cpu });

        // Check for classic Priority Inversion:
        // A high-priority thread is blocked (THREPLY/THMUTEX/THSEND) on a lower-priority holder
        // while a MEDIUM-priority unrelated thread runs on this CPU preempting progress!
        for (const [bKey, bInfo] of blockedThreads.entries()) {
          if (bInfo.priority > effectivePrio && bInfo.holderPriority !== null && effectivePrio > bInfo.holderPriority) {
            const invKey = `${bKey}|${k}|${bInfo.targetPid}`;
            if (!seenInversions.has(invKey)) {
              seenInversions.add(invKey);
              anomalies.push({
                id: 'QNX-RT-001',
                severity: 'high',
                kind: 'PRIORITY_INVERSION',
                timeUs: ev.timeUs,
                cpu: ev.cpu,
                message: `Priority inversion detected: ${labelOf(bInfo.pid, bInfo.tid)} (prio ${bInfo.priority}) blocked (${bInfo.reason}) on ${labelOf(bInfo.targetPid, 1)} (prio ${bInfo.holderPriority}) while medium-priority ${labelOf(pid, tid)} (prio ${effectivePrio}) ran on CPU:${String(ev.cpu).padStart(2, '0')}.`,
                recommendation:
                  'Verify QNX 8.0 _NTO_CHF_FIXED_PRIORITY is NOT set on the server channel so MsgSend() priority inheritance elevates the server thread, or use PTHREAD_PRIO_INHERIT on mutexes and isolate background tasks in an APS partition.',
              });
            }
          }
        }
      } else if (ev.subtype === 'THREADY' || ev.subtype === 'THRECEIVE' || ev.subtype === 'THDEAD' || ev.subtype === 'THNANOSLEEP') {
        const cur = cpuCurrent.get(ev.cpu);
        if (cur && cur.key === k) closeCpuSlice(ev.cpu, ev.timeUs);
        blockedThreads.delete(k);
        threadState.set(k, { state: ev.subtype, sinceUs: ev.timeUs, cpu: ev.cpu });
      } else if (ev.subtype === 'THREPLY' || ev.subtype === 'THSEND' || ev.subtype === 'THMUTEX' || ev.subtype === 'THCONDVAR') {
        const cur = cpuCurrent.get(ev.cpu);
        if (cur && cur.key === k) closeCpuSlice(ev.cpu, ev.timeUs);
        const targetPid = parseIntField(f.owner_pid ?? f.server_pid ?? f.target_pid);
        const holderPrio =
          parseIntField(f.owner_prio ?? f.server_prio) ??
          (targetPid !== null ? threadPriority.get(keyOf(targetPid, 1)) ?? null : null);
        blockedThreads.set(k, {
          pid,
          tid,
          priority: effectivePrio,
          sinceUs: ev.timeUs,
          reason: ev.subtype,
          targetPid,
          holderPriority: holderPrio,
        });
        threadState.set(k, { state: ev.subtype, sinceUs: ev.timeUs, cpu: ev.cpu });
      }
      continue;
    }

    if (ev.eventClass === 'KER_CALL') {
      const name = ev.subtype;
      kerCallCounts.set(name, (kerCallCounts.get(name) || 0) + 1);
      continue;
    }

    if (ev.eventClass === 'COMM') {
      const rcvid = f.rcvid || null;
      if (ev.subtype === 'SND_MESSAGE' || ev.subtype === 'SMSG') {
        const running = cpuCurrent.get(ev.cpu);
        const senderPid = parseIntField(f.spid) ?? running?.pid ?? 0;
        const senderTid = parseIntField(f.stid) ?? running?.tid ?? 1;
        const serverPid = pid ?? parseIntField(f.dpid) ?? 0;
        if (rcvid) {
          openIpc.set(rcvid, {
            rcvid,
            senderPid,
            senderTid,
            serverPid,
            sendUs: ev.timeUs,
            recvUs: null,
          });
        }
        // Track reply-blocked status for priority-inversion inference
        if (senderPid && serverPid) {
          const sKey = keyOf(senderPid, senderTid);
          const sPrio = threadPriority.get(sKey) ?? 10;
          const srvPrio = threadPriority.get(keyOf(serverPid, 1)) ?? null;
          if (srvPrio !== null && sPrio > srvPrio) {
            blockedThreads.set(sKey, {
              pid: senderPid,
              tid: senderTid,
              priority: sPrio,
              sinceUs: ev.timeUs,
              reason: 'MSG_REPLY_BLOCKED',
              targetPid: serverPid,
              holderPriority: srvPrio,
              rcvid,
            });
          }
        }
      } else if (ev.subtype === 'REC_MESSAGE' || ev.subtype === 'RMSG') {
        if (rcvid && openIpc.has(rcvid)) {
          openIpc.get(rcvid).recvUs = ev.timeUs;
        }
      } else if (ev.subtype === 'REPLY_MESSAGE' || ev.subtype === 'REPLY') {
        let pending = rcvid ? openIpc.get(rcvid) : null;
        if (!pending && pid !== null) {
          // Match by replying to waiting client pid
          for (const [k, v] of openIpc.entries()) {
            if (v.senderPid === pid) {
              pending = v;
              openIpc.delete(k);
              break;
            }
          }
        } else if (rcvid) {
          openIpc.delete(rcvid);
        }

        if (pending) {
          const rttUs = Math.max(0, Number((ev.timeUs - pending.sendUs).toFixed(2)));
          ipcTransactions.push({
            rcvid: pending.rcvid,
            fromPid: pending.senderPid,
            fromLabel: labelOf(pending.senderPid, pending.senderTid),
            toPid: pending.serverPid,
            toLabel: labelOf(pending.serverPid, 1),
            sendUs: pending.sendUs,
            replyUs: ev.timeUs,
            rttUs,
          });
          blockedThreads.delete(keyOf(pending.senderPid, pending.senderTid));

          const eKey = `${pending.senderPid}->${pending.serverPid}`;
          const prev = ipcEdges.get(eKey) || {
            fromPid: pending.senderPid,
            from: labelOf(pending.senderPid, pending.senderTid),
            toPid: pending.serverPid,
            to: labelOf(pending.serverPid, 1),
            count: 0,
            totalUs: 0,
            maxUs: 0,
          };
          prev.count += 1;
          prev.totalUs = Number((prev.totalUs + rttUs).toFixed(2));
          prev.maxUs = Math.max(prev.maxUs, rttUs);
          ipcEdges.set(eKey, prev);
        }
      }
      continue;
    }

    if (ev.eventClass === 'INT_ENTR' || (ev.eventClass === 'INTERRUPT' && ev.subtype === 'INT_ENTR')) {
      const irq = f.irq ?? f.int ?? ev.subtype;
      openIrqs.set(`${ev.cpu}:${irq}`, ev.timeUs);
      continue;
    }

    if (ev.eventClass === 'INT_EXIT' || (ev.eventClass === 'INTERRUPT' && ev.subtype === 'INT_EXIT')) {
      const irq = f.irq ?? f.int ?? ev.subtype;
      const startUs = openIrqs.get(`${ev.cpu}:${irq}`);
      if (startUs !== undefined) {
        openIrqs.delete(`${ev.cpu}:${irq}`);
        const durUs = Math.max(0, Number((ev.timeUs - startUs).toFixed(2)));
        if (!irqDurations.has(irq)) irqDurations.set(irq, []);
        irqDurations.get(irq).push(durUs);
        irqSamples.push({ irq: String(irq), cpu: ev.cpu, startUs, durationUs: durUs });
      }
    }
  }

  const endUs = events.length > 0 ? events[events.length - 1].timeUs : 0;
  for (const cpu of [...cpuCurrent.keys()]) {
    closeCpuSlice(cpu, endUs);
  }

  const durationUs = Math.max(1, endUs);
  const cpus = [...cpuSet].sort((a, b) => a - b);

  // Per-thread CPU summary
  const threads = [...threadRuntimeUs.entries()]
    .map(([key, runUs]) => {
      const [pStr, tStr] = key.split(':');
      const pid = Number(pStr);
      const tid = Number(tStr);
      return {
        key,
        pid,
        tid,
        label: labelOf(pid, tid),
        priority: threadPriority.get(key) ?? 10,
        runtimeUs: Number(runUs.toFixed(2)),
        cpuPct: Number(((runUs / durationUs) * 100).toFixed(1)),
      };
    })
    .sort((a, b) => b.runtimeUs - a.runtimeUs);

  // Per-IRQ percentile stats
  const irqStats = [...irqDurations.entries()].map(([irq, vals]) => {
    const sorted = [...vals].sort((a, b) => a - b);
    const maxUs = sorted[sorted.length - 1];
    if (maxUs >= 250) {
      anomalies.push({
        id: 'QNX-RT-002',
        severity: 'medium',
        kind: 'HIGH_IRQ_LATENCY',
        timeUs: irqSamples.find((s) => s.irq === String(irq) && s.durationUs === maxUs)?.startUs ?? 0,
        cpu: 0,
        message: `IRQ ${irq} handler latency reached ${maxUs} us (threshold 250 us).`,
        recommendation:
          'Prefer InterruptAttachEvent() with a dedicated IST (Interrupt Service Thread) over long-running InterruptAttach() kernel ISR handlers in QNX 8.0.',
      });
    }
    return {
      irq: String(irq),
      count: sorted.length,
      minUs: sorted[0],
      p50Us: percentile(sorted, 50),
      p95Us: percentile(sorted, 95),
      p99Us: percentile(sorted, 99),
      maxUs,
    };
  });

  // Check slow IPC RTT (> 1000 us)
  const slowIpcThresholdUs = options.slowIpcThresholdUs ?? 1000;
  for (const tx of ipcTransactions) {
    if (tx.rttUs >= slowIpcThresholdUs) {
      anomalies.push({
        id: 'QNX-RT-003',
        severity: tx.rttUs >= 2500 ? 'high' : 'medium',
        kind: 'SLOW_IPC_RTT',
        timeUs: tx.sendUs,
        cpu: 0,
        message: `MsgSend RTT ${tx.rttUs} us from ${tx.fromLabel} -> ${tx.toLabel} (rcvid ${tx.rcvid}) exceeded ${slowIpcThresholdUs} us threshold.`,
        recommendation:
          'Inspect server thread pool concurrency (resmgr dispatch pool), priority inheritance flags, and whether non-blocking pulses (MsgSendPulse) should replace synchronous MsgSend.',
      });
    }
  }

  // Flag any IPC left unreplied at end of capture
  for (const pending of openIpc.values()) {
    anomalies.push({
      id: 'QNX-RT-004',
      severity: 'info',
      kind: 'UNREPLIED_IPC',
      timeUs: pending.sendUs,
      cpu: 0,
      message: `Unreplied MsgSend (rcvid ${pending.rcvid}) from ${labelOf(pending.senderPid, pending.senderTid)} -> ${labelOf(pending.serverPid, 1)} open at end of trace.`,
      recommendation: 'Confirm whether trace capture ended mid-transaction or server thread deadlocked before MsgReply().',
    });
  }

  const kerCalls = [...kerCallCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  const ipcSummary = [...ipcEdges.values()]
    .map((e) => ({ ...e, avgUs: Number((e.totalUs / e.count).toFixed(2)) }))
    .sort((a, b) => b.maxUs - a.maxUs);

  return {
    cyclesPerSec,
    totalEvents: events.length,
    skippedLines,
    durationUs: Number(endUs.toFixed(2)),
    cpus,
    processCount: processNames.size,
    threadCount: threads.length,
    segments,
    threads,
    kerCalls,
    irqStats,
    irqSamples,
    ipcTransactions,
    ipcSummary,
    anomalies,
  };
}
