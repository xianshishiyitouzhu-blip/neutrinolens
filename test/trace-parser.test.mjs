import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseTraceprinter, analyzeTrace, percentile } from '../src/trace-parser.js';
import { SAMPLE_TRACES } from '../src/samples.js';

describe('trace-parser (QNX 8.0 traceprinter)', () => {
  it('computes exact nearest-rank percentiles', () => {
    assert.equal(percentile([], 50), 0);
    assert.equal(percentile([10, 20, 30, 40, 50], 50), 30);
    assert.equal(percentile([10, 20, 30, 40, 50], 95), 50);
    assert.equal(percentile([70, 330], 50), 70);
    assert.equal(percentile([70, 330], 99), 330);
  });

  it('detects QNX-RT-001 priority inversion, QNX-RT-002 IRQ 42 spike (330 us), and QNX-RT-003 slow IPC RTT (1820 us) in adasInversion', () => {
    const report = analyzeTrace(SAMPLE_TRACES.adasInversion.content);

    assert.equal(report.cyclesPerSec, 1_000_000);
    assert.equal(report.skippedLines, 0);
    assert.deepEqual(report.cpus, [0, 1]);
    assert.equal(report.totalEvents, 36);
    assert.equal(report.ipcTransactions.length, 2);

    const slowTx = report.ipcTransactions.find((t) => t.rcvid === '0x000000a1');
    assert.ok(slowTx, 'expected rcvid 0x000000a1 transaction');
    assert.equal(slowTx.rttUs, 1820);

    const fastTx = report.ipcTransactions.find((t) => t.rcvid === '0x000000a2');
    assert.ok(fastTx, 'expected rcvid 0x000000a2 transaction');
    assert.equal(fastTx.rttUs, 160);

    const irq42 = report.irqStats.find((s) => s.irq === '42');
    assert.ok(irq42, 'expected IRQ 42 stats');
    assert.equal(irq42.count, 2);
    assert.equal(irq42.minUs, 70);
    assert.equal(irq42.maxUs, 330);

    const ruleIds = report.anomalies.map((a) => a.id);
    assert.ok(ruleIds.includes('QNX-RT-001'), 'expected QNX-RT-001 priority inversion');
    assert.ok(ruleIds.includes('QNX-RT-002'), 'expected QNX-RT-002 high IRQ latency');
    assert.ok(ruleIds.includes('QNX-RT-003'), 'expected QNX-RT-003 slow IPC RTT');
    assert.ok(!ruleIds.includes('QNX-RT-004'), 'should not report unreplied IPC');

    assert.ok(report.segments.length >= 6, 'expected SMP Gantt slices');
    assert.ok(report.threads.length >= 4, 'expected per-thread CPU utilization rows');
    assert.ok(report.kerCalls.some((k) => k.name === 'MSG_SENDV' && k.count === 2));
  });

  it('reports zero anomalies and exact 140 us IPC RTT on healthyServo', () => {
    const report = analyzeTrace(SAMPLE_TRACES.healthyServo.content);
    assert.equal(report.anomalies.length, 0);
    assert.equal(report.ipcTransactions.length, 1);
    assert.equal(report.ipcTransactions[0].rttUs, 140);
    assert.equal(report.irqStats.length, 1);
    assert.equal(report.irqStats[0].maxUs, 42);
  });

  it('flags QNX-RT-004 when a MsgSend remains unreplied at end of trace', () => {
    const sample = [
      'TRACE_CYCLES_PER_SEC::1000000',
      't:0x00000000 CPU:00 PROCESS :PROCCREATE_NAME ppid:1 pid:10 name:/proc/boot/client',
      't:0x00000005 CPU:00 PROCESS :PROCCREATE_NAME ppid:1 pid:20 name:/proc/boot/server',
      't:0x00000010 CPU:00 THREAD  :THRUNNING pid:10 tid:1 priority:30',
      't:0x00000020 CPU:00 COMM    :SND_MESSAGE rcvid:0xdeadbeef spid:10 stid:1 pid:20',
    ].join('\n');

    const report = analyzeTrace(sample);
    assert.equal(report.ipcTransactions.length, 0);
    const unreplied = report.anomalies.find((a) => a.id === 'QNX-RT-004');
    assert.ok(unreplied, 'expected QNX-RT-004 unreplied IPC anomaly');
    assert.match(unreplied.message, /0xdeadbeef/);
  });

  it('scales custom cycles_per_sec headers and CLI overrides accurately', () => {
    const raw = [
      't:0 CPU:00 THREAD :THRUNNING pid:10 tid:1 priority:20',
      't:500000 CPU:00 THREAD :THREADY pid:10 tid:1 priority:20',
    ].join('\n');

    const parsed = parseTraceprinter(raw, { cyclesPerSec: 1_000_000_000 });
    assert.equal(parsed.cyclesPerSec, 1_000_000_000);
    assert.equal(parsed.events[1].timeUs, 500);
  });
});
