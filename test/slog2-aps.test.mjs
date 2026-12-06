import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseSlog2, correlateSlog2WithTrace } from '../src/slog2-parser.js';
import { analyzeTrace } from '../src/trace-parser.js';
import { APS_PRESETS, validateApsConfig, simulateAps } from '../src/aps-simulator.js';
import { lintBuildfile } from '../src/ifs-linter.js';
import { toSarif, toMarkdownBrief } from '../src/exporters.js';
import { SAMPLE_SLOG2, SAMPLE_TRACES, SAMPLE_BUILDFILES } from '../src/samples.js';

describe('slog2-parser, aps-simulator & exporters', () => {
  it('parses month-date, ISO-8601, and relative t:us slog2info lines accurately', () => {
    const mixed = [
      'Jan 01 00:00:12.400 brake_ctrl.4102 main* 0 I Startup complete',
      'Jan 01 00:00:12.405 brake_ctrl.4102 main* 1 C Deadline jitter: 3180us',
      '2026-12-06 10:14:02.118 io_sock.2048 net 2 W rx ring 85% full',
      't:1200us sensor_hub.3077 ipc 3 E MsgSend timeout',
    ].join('\n');

    const res = parseSlog2(mixed);
    assert.equal(res.totalRecords, 4);
    assert.equal(res.skippedLines, 0);
    assert.equal(res.errorCount, 2);
    assert.equal(res.warningCount, 1);
    assert.equal(res.records[0].bufferName, 'main');
    assert.equal(res.records[1].severity, 'CRITICAL');
    assert.equal(res.records[1].offsetUs, 5000);
    assert.equal(res.records[3].offsetUs, 1200);
  });

  it('correlates SAMPLE_SLOG2 critical brake_ctrl entry with adasInversion trace anomalies', () => {
    const slog = parseSlog2(SAMPLE_SLOG2);
    const trace = analyzeTrace(SAMPLE_TRACES.adasInversion.content);
    const corr = correlateSlog2WithTrace(slog, trace, 2000);

    assert.equal(slog.totalRecords, 6);
    assert.equal(slog.errorCount, 1);
    assert.equal(slog.warningCount, 2);
    assert.ok(corr.length >= 2, 'expected >= 2 correlated severe log entries');

    const crit = corr.find((c) => c.severity === 'CRITICAL' && c.bufferSet === 'brake_ctrl');
    assert.ok(crit, 'expected critical brake_ctrl correlation');
    assert.equal(crit.offsetUs, 2180);
    assert.ok(crit.matchedAnomalies.some((m) => m.id === 'QNX-RT-003' && m.deltaUs === 1820));
  });

  it('validates APS constraints: budget sum > 100%, duplicate names, and window range [8,400]', () => {
    const bad = validateApsConfig({
      windowMs: 500,
      partitions: [
        { name: 'System', budgetPct: 60, criticalMs: 0 },
        { name: 'System', budgetPct: 55, criticalMs: 0 },
      ],
    });
    assert.equal(bad.valid, false);
    assert.equal(bad.budgetSum, 115);
    assert.ok(bad.errors.some((e) => e.includes('[8, 400]')));
    assert.ok(bad.errors.some((e) => e.includes('Duplicate')));
    assert.ok(bad.errors.some((e) => e.includes('115%')));
  });

  it('guarantees minimum budgets in adas-braking-overload and prevents HMI_Diag starvation', () => {
    const preset = APS_PRESETS.find((p) => p.id === 'adas-braking-overload');
    const sim = simulateAps(preset);

    assert.equal(sim.validation.valid, true);
    assert.equal(sim.overloaded, true);
    assert.equal(sim.bankruptcies.length, 0);

    const brake = sim.results.find((r) => r.name === 'BrakeCtrl');
    const cam = sim.results.find((r) => r.name === 'CameraInf');
    const hmi = sim.results.find((r) => r.name === 'HMI_Diag');

    assert.equal(brake.grantedPct, 32);
    assert.equal(hmi.grantedPct, 10);
    assert.equal(hmi.noApsPct, 0);
    assert.equal(hmi.savedByApsPct, 10);
    assert.ok(cam.throttledPct > 0, 'runaway CameraInf should be throttled under APS');
    assert.match(sim.buildfileSnippet, /sched_aps BrakeCtrl 35 12/);
  });

  it('redistributes unused slack in robotics-slack-sharing (work-conserving)', () => {
    const preset = APS_PRESETS.find((p) => p.id === 'robotics-slack-sharing');
    const sim = simulateAps(preset);

    assert.equal(sim.overloaded, false);
    const planner = sim.results.find((r) => r.name === 'PathPlanner');
    assert.equal(planner.grantedPct, 54);
    assert.equal(planner.slackBonusPct, 29);
  });

  it('flags InfusionCtrl critical budget bankruptcy in critical-bankruptcy preset', () => {
    const preset = APS_PRESETS.find((p) => p.id === 'critical-bankruptcy');
    const sim = simulateAps(preset);

    assert.equal(sim.bankruptcies.length, 1);
    assert.equal(sim.bankruptcies[0].partition, 'InfusionCtrl');
    assert.equal(sim.bankruptcies[0].policy, 'CANCEL_BUDGET');
    const inf = sim.results.find((r) => r.name === 'InfusionCtrl');
    assert.equal(inf.isBankrupt, true);
  });

  it('exports valid SARIF 2.1.0 and Markdown briefs', () => {
    const traceReport = analyzeTrace(SAMPLE_TRACES.adasInversion.content);
    const ifsReport = lintBuildfile(SAMPLE_BUILDFILES.legacyInsecure.content, { profile: 'production' });
    const slogReport = parseSlog2(SAMPLE_SLOG2);
    const apsReport = simulateAps(APS_PRESETS[0]);

    const sarif = toSarif({ traceReport, ifsReport, buildfileUri: 'legacy.build', traceUri: 'adas.txt' });
    assert.equal(sarif.version, '2.1.0');
    assert.equal(sarif.runs.length, 1);
    assert.equal(sarif.runs[0].tool.driver.name, 'NeutrinoLens');
    assert.ok(sarif.runs[0].tool.driver.rules.length >= 8);
    assert.equal(sarif.runs[0].results.length, ifsReport.findings.length + traceReport.anomalies.length);

    const md = toMarkdownBrief({ traceReport, ifsReport, slogReport, apsReport });
    assert.match(md, /# NeutrinoLens/);
    assert.match(md, /QNX-RT-001/);
    assert.match(md, /QNX-IFS-004/);
    assert.match(md, /APS Partition Budget Simulation/);
  });
});
