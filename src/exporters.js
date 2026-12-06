/**
 * Report exporters for CI/CD integration:
 *  - SARIF 2.1.0 (compatible with GitHub Code Scanning)
 *  - Concise Markdown RTOS Audit Brief
 */

export function toSarif({ ifsReport = null, traceReport = null, buildfileUri = 'qnx8.build', traceUri = 'trace.txt' }) {
  const results = [];
  const rulesMap = new Map();

  const registerRule = (id, shortDescription, level) => {
    if (!rulesMap.has(id)) {
      rulesMap.set(id, {
        id,
        shortDescription: { text: shortDescription },
        defaultConfiguration: { level },
      });
    }
  };

  if (ifsReport) {
    for (const f of ifsReport.findings || []) {
      const level = f.severity === 'error' ? 'error' : f.severity === 'warning' ? 'warning' : 'note';
      registerRule(f.ruleId, f.fix || f.message, level);
      results.push({
        ruleId: f.ruleId,
        level,
        message: { text: `${f.message} Fix: ${f.fix}` },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: buildfileUri },
              region: { startLine: Math.max(1, f.line || 1) },
            },
          },
        ],
      });
    }
  }

  if (traceReport) {
    for (const a of traceReport.anomalies || []) {
      const level = a.severity === 'high' ? 'error' : a.severity === 'medium' ? 'warning' : 'note';
      registerRule(a.id, a.kind, level);
      results.push({
        ruleId: a.id,
        level,
        message: { text: `${a.message} Recommendation: ${a.recommendation}` },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: traceUri },
              region: { startLine: 1 },
            },
          },
        ],
      });
    }
  }

  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'NeutrinoLens',
            version: '1.0.0',
            informationUri: 'https://github.com/xianshishiyitouzhu-blip/neutrinolens',
            rules: [...rulesMap.values()],
          },
        },
        results,
      },
    ],
  };
}

export function toMarkdownBrief({ traceReport = null, ifsReport = null, slogReport = null, apsReport = null }) {
  const lines = ['# NeutrinoLens — QNX 8.0 Host Analysis Report', ''];

  if (traceReport) {
    lines.push('## 1. Kernel Trace (`traceprinter`) Analysis');
    lines.push(`- **Events Parsed:** ${traceReport.totalEvents} | **Duration:** ${traceReport.durationUs} µs | **CPUs:** ${traceReport.cpus.join(', ')}`);
    lines.push(`- **IPC Transactions:** ${traceReport.ipcTransactions.length} | **IRQs Tracked:** ${traceReport.irqSamples.length} | **Anomalies:** ${traceReport.anomalies.length}`);
    if (traceReport.anomalies.length > 0) {
      lines.push('');
      for (const a of traceReport.anomalies) {
        lines.push(`- **[${a.severity.toUpperCase()}] \`${a.id}\` (${a.kind} @ ${a.timeUs} µs):** ${a.message}`);
      }
    }
    lines.push('');
  }

  if (ifsReport) {
    lines.push('## 2. `mkifs` `.build` Static Audit');
    lines.push(`- **Readiness Score:** **${ifsReport.score}/100 (Grade ${ifsReport.grade})** | **Profile:** \`${ifsReport.profile}\` | **Arch:** \`${ifsReport.summary.virtualArch}\``);
    lines.push(`- **Errors:** ${ifsReport.counts.error} | **Warnings:** ${ifsReport.counts.warning} | **Info:** ${ifsReport.counts.info}`);
    if (ifsReport.findings.length > 0) {
      lines.push('');
      for (const f of ifsReport.findings) {
        lines.push(`- **[${f.severity.toUpperCase()}] \`${f.ruleId}\` (L${f.line}):** ${f.message}`);
      }
    }
    lines.push('');
  }

  if (slogReport) {
    lines.push('## 3. `slog2info` System Log Summary');
    lines.push(`- **Total Records:** ${slogReport.totalRecords} | **Errors/Critical:** ${slogReport.errorCount} | **Warnings:** ${slogReport.warningCount}`);
    lines.push('');
  }

  if (apsReport) {
    lines.push('## 4. APS Partition Budget Simulation');
    lines.push(`- **Window:** ${apsReport.windowMs} ms | **Total Budget Sum:** ${apsReport.validation.budgetSum}% | **Demand:** ${apsReport.totalDemandPct}% | **Bankruptcies:** ${apsReport.bankruptcies.length}`);
    lines.push('');
  }

  return lines.join('\n');
}
