import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lintBuildfile, buildStarterSecpol } from '../src/ifs-linter.js';
import { SAMPLE_BUILDFILES } from '../src/samples.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

describe('ifs-linter (QNX 8.0 mkifs .build static rules)', () => {
  it('flags expected QNX-IFS rules on legacyInsecure buildfile in production profile', () => {
    const report = lintBuildfile(SAMPLE_BUILDFILES.legacyInsecure.content, { profile: 'production' });
    const ids = new Set(report.findings.map((f) => f.ruleId));

    for (const expected of [
      'QNX-IFS-004', // io-pkt -> io-sock
      'QNX-IFS-005', // sched_aps without [module=aps]
      'QNX-IFS-006', // missing secpolpush
      'QNX-IFS-007', // perms=0777
      'QNX-IFS-008', // qconn exposed
      'QNX-IFS-009', // service without on -T
      'QNX-IFS-011', // duplicate libc.so
      'QNX-IFS-012', // missing ldqnx-64.so.2 symlink
    ]) {
      assert.ok(ids.has(expected), `expected rule ${expected} in findings: ${[...ids].join(', ')}`);
    }
    assert.equal(report.grade, 'D');
    assert.ok(report.counts.error >= 4);
  });

  it('scores hardenedQnx8 buildfile >= 95 with zero errors', () => {
    const devReport = lintBuildfile(SAMPLE_BUILDFILES.hardenedQnx8.content, { profile: 'development' });
    assert.equal(devReport.counts.error, 0);
    assert.equal(devReport.counts.warning, 0);
    assert.equal(devReport.score, 100);
    assert.equal(devReport.grade, 'A');

    const prodReport = lintBuildfile(SAMPLE_BUILDFILES.hardenedQnx8.content, { profile: 'production' });
    assert.equal(prodReport.counts.error, 0);
    assert.ok(prodReport.score >= 95, `expected score >= 95, got ${prodReport.score}`);
    assert.ok(prodReport.findings.some((f) => f.ruleId === 'QNX-IFS-010' && f.severity === 'info'));
  });

  it('validates shipped qnx-target/qnx8-qemu-x86_64.build cleanly at 100/100 (development)', () => {
    const buildPath = path.join(REPO_ROOT, 'qnx-target', 'qnx8-qemu-x86_64.build');
    const source = fs.readFileSync(buildPath, 'utf8');
    const report = lintBuildfile(source, { profile: 'development' });

    assert.equal(report.counts.error, 0);
    assert.equal(report.counts.warning, 0);
    assert.equal(report.score, 100);
    assert.equal(report.summary.virtualArch, 'x86_64');
    assert.equal(report.summary.hasApsModule, true);
    assert.equal(report.summary.hasSecpolPush, true);
    assert.equal(report.summary.hasInstrKernel, true);
  });

  it('catches structural omissions (QNX-IFS-001, 002, 003) on empty input', () => {
    const report = lintBuildfile('# empty buildfile\n');
    const ids = new Set(report.findings.map((f) => f.ruleId));
    assert.ok(ids.has('QNX-IFS-001'));
    assert.ok(ids.has('QNX-IFS-002'));
    assert.ok(ids.has('QNX-IFS-003'));
  });

  it('generates valid starter QNX 8.0 secpolcompile policy structure', () => {
    const policy = buildStarterSecpol(['slogger2', 'io-sock', 'brake_ctrl'], ['console_t']);
    assert.match(policy, /^# Auto-generated QNX SDP 8\.0/m);
    assert.match(policy, /\bbegin_policy\b/);
    assert.match(policy, /\bend_policy\b/);
    assert.match(policy, /type slogger2_t;/);
    assert.match(policy, /allow_attach slogger2_t \/dev\/slog2;/);
    assert.match(policy, /type io_sock_t;/);
    assert.match(policy, /allow_attach io_sock_t \/dev\/socket;/);
    assert.match(policy, /type brake_ctrl_t;/);
    assert.match(policy, /type console_t;/);
  });
});
