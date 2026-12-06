#!/usr/bin/env node
/**
 * NeutrinoLens CLI — Zero-dependency QNX SDP 8.0 Host Analysis Suite.
 *
 * Subcommands:
 *   demo                                              Run built-in synthetic reference suite
 *   trace <file> [--cycles-per-sec N] [--slow-ipc-us N] [--json|--sarif]
 *   lint-ifs <file> [--profile development|production] [--emit-secpol] [--json|--sarif]
 *   slog2 <file> [--trace <traceFile>] [--window-us N] [--json]
 *   aps <presetId|jsonFile> [--json]
 *   report [--trace <f>] [--ifs <f>] [--slog2 <f>] [--aps <preset|f>] [--profile dev|prod] [--format md|sarif|json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { analyzeTrace } from '../src/trace-parser.js';
import { lintBuildfile } from '../src/ifs-linter.js';
import { parseSlog2, correlateSlog2WithTrace } from '../src/slog2-parser.js';
import { APS_PRESETS, simulateAps } from '../src/aps-simulator.js';
import { SAMPLE_TRACES, SAMPLE_BUILDFILES, SAMPLE_SLOG2 } from '../src/samples.js';
import { toSarif, toMarkdownBrief } from '../src/exporters.js';

function printUsage(stream = process.stdout) {
  stream.write(
    [
      'NeutrinoLens v1.0.0 — QNX SDP 8.0 Host Analysis CLI',
      '',
      'Usage:',
      '  neutrinolens demo [--json]',
      '  neutrinolens trace <file> [--cycles-per-sec N] [--slow-ipc-us N] [--json | --sarif]',
      '  neutrinolens lint-ifs <file> [--profile development|production] [--emit-secpol] [--json | --sarif]',
      '  neutrinolens slog2 <file> [--trace <traceFile>] [--window-us N] [--json]',
      '  neutrinolens aps <presetId|jsonFile> [--json]',
      '  neutrinolens report [--trace <f>] [--ifs <f>] [--slog2 <f>] [--aps <preset|f>] [--profile development|production] [--format md|sarif|json]',
      '',
      `Built-in APS presets: ${APS_PRESETS.map((p) => p.id).join(', ')}`,
      '',
    ].join('\n')
  );
}

function parseFlags(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
    } else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (
          ['json', 'sarif', 'emit-secpol', 'help'].includes(key) ||
          next === undefined ||
          next.startsWith('--')
        ) {
          flags[key] = true;
        } else {
          flags[key] = next;
          i += 1;
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function readTextFile(filePath, label) {
  if (!filePath) {
    throw new Error(`Missing required ${label} file path.`);
  }
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} file not found: ${filePath}`);
  }
  return fs.readFileSync(filePath, 'utf8');
}

function parsePositiveNum(raw, flagName) {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Invalid numeric value for --${flagName}: ${raw}`);
  }
  return n;
}

function normalizeProfile(raw) {
  if (!raw || raw === 'dev' || raw === 'development') return 'development';
  if (raw === 'prod' || raw === 'production') return 'production';
  throw new Error(`Invalid --profile "${raw}". Expected "development" or "production".`);
}

function resolveApsConfig(target) {
  if (!target) return APS_PRESETS[0];
  const preset = APS_PRESETS.find((p) => p.id === target);
  if (preset) return preset;
  const text = readTextFile(target, 'APS config');
  return JSON.parse(text);
}

function runDemo(flags) {
  const adasTrace = analyzeTrace(SAMPLE_TRACES.adasInversion.content);
  const healthyTrace = analyzeTrace(SAMPLE_TRACES.healthyServo.content);
  const legacyIfs = lintBuildfile(SAMPLE_BUILDFILES.legacyInsecure.content, { profile: 'production' });
  const hardenedIfs = lintBuildfile(SAMPLE_BUILDFILES.hardenedQnx8.content, { profile: 'development' });
  const slog = parseSlog2(SAMPLE_SLOG2);
  const correlations = correlateSlog2WithTrace(slog, adasTrace, 2000);
  const aps = simulateAps(APS_PRESETS[0]);

  if (flags.json) {
    process.stdout.write(
      JSON.stringify({ adasTrace, healthyTrace, legacyIfs, hardenedIfs, slog, correlations, aps }, null, 2) + '\n'
    );
    return;
  }

  const lines = [
    '=== NeutrinoLens — QNX SDP 8.0 Reference Demo (Synthetic Fixtures) ===',
    '',
    `[Trace: adasInversion] ${adasTrace.totalEvents} events | ${adasTrace.durationUs} us | CPUs: ${adasTrace.cpus.join(',')} | IPC: ${adasTrace.ipcTransactions.length} | Anomalies: ${adasTrace.anomalies.length}`,
    ...adasTrace.anomalies.map((a) => `  - [${a.severity.toUpperCase()}] ${a.id} (${a.kind} @ ${a.timeUs} us): ${a.message}`),
    `[Trace: healthyServo]  ${healthyTrace.totalEvents} events | ${healthyTrace.durationUs} us | IPC: ${healthyTrace.ipcTransactions.length} (RTT ${healthyTrace.ipcTransactions[0]?.rttUs ?? 0} us) | Anomalies: ${healthyTrace.anomalies.length}`,
    '',
    `[IFS: legacyInsecure (production)]  Score ${legacyIfs.score}/100 (Grade ${legacyIfs.grade}) | ${legacyIfs.counts.error} err, ${legacyIfs.counts.warning} warn, ${legacyIfs.counts.info} info`,
    `[IFS: hardenedQnx8   (development)] Score ${hardenedIfs.score}/100 (Grade ${hardenedIfs.grade}) | ${hardenedIfs.counts.error} err, ${hardenedIfs.counts.warning} warn, ${hardenedIfs.counts.info} info`,
    '',
    `[slog2info] ${slog.totalRecords} records (${slog.errorCount} crit/err, ${slog.warningCount} warn) | Trace correlations (<=2000 us): ${correlations.length}`,
    ...correlations.map(
      (c) => `  - L${c.logLine} [${c.severity}] ${c.bufferSet} @ ${c.offsetUs} us -> ${c.matchedAnomalies.map((m) => `${m.id}(Δ${m.deltaUs}us)`).join(', ')}`
    ),
    '',
    `[APS: ${APS_PRESETS[0].id}] Window ${aps.windowMs} ms | Budget sum ${aps.validation.budgetSum}% | Demand ${aps.totalDemandPct}% | Overloaded: ${aps.overloaded}`,
    ...aps.results.map(
      (r) =>
        `  - ${r.name.padEnd(13)} budget=${String(r.budgetPct).padStart(2)}% demand=${String(r.demandPct).padStart(2)}% aps=${String(r.grantedPct).padStart(5)}% noAps=${String(r.noApsPct).padStart(5)}% saved=+${r.savedByApsPct}%`
    ),
    '',
  ];
  process.stdout.write(lines.join('\n'));
}

function main() {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    printUsage();
    return;
  }

  const { positionals, flags } = parseFlags(rest);
  if (flags.help) {
    printUsage();
    return;
  }

  if (cmd === 'demo') {
    runDemo(flags);
    return;
  }

  if (cmd === 'trace') {
    const filePath = positionals[0];
    const text = readTextFile(filePath, 'trace');
    const cyclesPerSec = parsePositiveNum(flags['cycles-per-sec'], 'cycles-per-sec');
    const slowIpcThresholdUs = parsePositiveNum(flags['slow-ipc-us'], 'slow-ipc-us');
    const report = analyzeTrace(text, { cyclesPerSec, slowIpcThresholdUs });
    if (flags.sarif) {
      process.stdout.write(
        JSON.stringify(toSarif({ traceReport: report, traceUri: path.basename(filePath) }), null, 2) + '\n'
      );
      return;
    }
    if (flags.json) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      return;
    }
    process.stdout.write(toMarkdownBrief({ traceReport: report }) + '\n');
    return;
  }

  if (cmd === 'lint-ifs') {
    const filePath = positionals[0];
    const text = readTextFile(filePath, 'buildfile');
    const profile = normalizeProfile(flags.profile);
    const report = lintBuildfile(text, { profile });
    if (flags['emit-secpol']) {
      process.stdout.write(report.generatedSecpol + '\n');
      return;
    }
    if (flags.sarif) {
      process.stdout.write(
        JSON.stringify(toSarif({ ifsReport: report, buildfileUri: path.basename(filePath) }), null, 2) + '\n'
      );
      return;
    }
    if (flags.json) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      return;
    }
    process.stdout.write(toMarkdownBrief({ ifsReport: report }) + '\n');
    return;
  }

  if (cmd === 'slog2') {
    const filePath = positionals[0];
    const text = readTextFile(filePath, 'slog2');
    const slogReport = parseSlog2(text);
    const windowUs = parsePositiveNum(flags['window-us'], 'window-us') ?? 2000;
    let correlations = [];
    if (flags.trace) {
      const traceText = readTextFile(flags.trace, 'trace');
      const traceReport = analyzeTrace(traceText);
      correlations = correlateSlog2WithTrace(slogReport, traceReport, windowUs);
    }
    if (flags.json) {
      process.stdout.write(JSON.stringify({ slogReport, windowUs, correlations }, null, 2) + '\n');
      return;
    }
    const lines = [
      toMarkdownBrief({ slogReport }).trimEnd(),
      ...(flags.trace
        ? [
            `- **Trace Correlations (<= ${windowUs} us):** ${correlations.length}`,
            ...correlations.map(
              (c) => `  - L${c.logLine} [${c.severity}] ${c.bufferSet} @ ${c.offsetUs} us: ${c.message} -> ${c.matchedAnomalies.map((m) => m.id).join(', ')}`
            ),
          ]
        : []),
      '',
    ];
    process.stdout.write(lines.join('\n'));
    return;
  }

  if (cmd === 'aps') {
    const target = positionals[0] || APS_PRESETS[0].id;
    const config = resolveApsConfig(target);
    const report = simulateAps(config);
    if (flags.json) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      return;
    }
    const lines = [
      toMarkdownBrief({ apsReport: report }).trimEnd(),
      `- **Valid:** ${report.validation.valid} | **Overloaded:** ${report.overloaded} | **Idle:** ${report.idlePct}%`,
      '',
      ...report.results.map(
        (r) =>
          `- **${r.name}** (prio ${r.priority}): budget ${r.budgetPct}%, demand ${r.demandPct}%, APS granted ${r.grantedPct}% (${r.grantedMs} ms), no-APS ${r.noApsPct}%, saved +${r.savedByApsPct}%${r.isBankrupt ? ' [BANKRUPT]' : ''}`
      ),
      '',
      '```',
      report.buildfileSnippet,
      '```',
      '',
    ];
    process.stdout.write(lines.join('\n'));
    return;
  }

  if (cmd === 'report') {
    const profile = normalizeProfile(flags.profile);
    const format = String(flags.format || 'md').toLowerCase();
    if (!['md', 'sarif', 'json'].includes(format)) {
      throw new Error(`Invalid --format "${format}". Expected md, sarif, or json.`);
    }
    const traceReport = flags.trace ? analyzeTrace(readTextFile(flags.trace, 'trace')) : null;
    const ifsReport = flags.ifs ? lintBuildfile(readTextFile(flags.ifs, 'buildfile'), { profile }) : null;
    const slogReport = flags.slog2 ? parseSlog2(readTextFile(flags.slog2, 'slog2')) : null;
    const apsReport = flags.aps ? simulateAps(resolveApsConfig(flags.aps)) : null;

    if (!traceReport && !ifsReport && !slogReport && !apsReport) {
      throw new Error('Provide at least one input flag: --trace, --ifs, --slog2, or --aps.');
    }

    if (format === 'sarif') {
      const sarif = toSarif({
        traceReport,
        ifsReport,
        traceUri: flags.trace ? path.basename(flags.trace) : 'trace.txt',
        buildfileUri: flags.ifs ? path.basename(flags.ifs) : 'qnx8.build',
      });
      process.stdout.write(JSON.stringify(sarif, null, 2) + '\n');
      return;
    }
    if (format === 'json') {
      const correlations =
        slogReport && traceReport ? correlateSlog2WithTrace(slogReport, traceReport, 2000) : [];
      process.stdout.write(
        JSON.stringify({ traceReport, ifsReport, slogReport, correlations, apsReport }, null, 2) + '\n'
      );
      return;
    }
    process.stdout.write(toMarkdownBrief({ traceReport, ifsReport, slogReport, apsReport }) + '\n');
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run with --help to view usage.`);
}

try {
  main();
} catch (err) {
  process.stderr.write(`Error: ${err.message}\n`);
  process.exit(1);
}
