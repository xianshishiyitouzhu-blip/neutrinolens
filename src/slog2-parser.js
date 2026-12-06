/**
 * QNX Neutrino 8.0 `slog2info` Structured Log Parser & Trace Correlator.
 *
 * Parses standard `slog2info` output lines such as:
 *   Jan 01 00:00:12.405          brake_ctrl.4102   main*   0  C  Deadline jitter: 3180us
 *   2026-12-06 10:14:02.118      io_sock.2048      net     1  W  rx ring 85% full
 *   t:1200us                     sensor_hub.3077   ipc     2  E  MsgSend timeout (errno=260)
 *
 * QNX slog2 severity codes:
 *   0=SHUTDOWN(S), 1=CRITICAL(C), 2=ERROR(E), 3=WARNING(W), 4=NOTICE(N), 5=INFO(I), 6=DEBUG1(D1), 7=DEBUG2(D2)
 */

export const SEVERITY_MAP = Object.freeze({
  S: 'SHUTDOWN',
  SHUTDOWN: 'SHUTDOWN',
  C: 'CRITICAL',
  CRIT: 'CRITICAL',
  CRITICAL: 'CRITICAL',
  E: 'ERROR',
  ERR: 'ERROR',
  ERROR: 'ERROR',
  W: 'WARNING',
  WARN: 'WARNING',
  WARNING: 'WARNING',
  N: 'NOTICE',
  NOTICE: 'NOTICE',
  I: 'INFO',
  INFO: 'INFO',
  D: 'DEBUG1',
  D1: 'DEBUG1',
  DEBUG1: 'DEBUG1',
  D2: 'DEBUG2',
  DEBUG2: 'DEBUG2',
});

const STANDARD_RE =
  /^(?:([A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?)|(\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?)|t:(\d+(?:\.\d+)?)(us|ms)?)\s+([A-Za-z0-9_./-]+?)(?:\.(\d+))?\s+([A-Za-z0-9_*.-]+)\s+(\d+)\s+([A-Za-z0-9]+)\s+(.*)$/;

function parseTimeMs(monStr, isoStr, relNum, relUnit) {
  if (relNum !== undefined) {
    const v = Number(relNum);
    return relUnit === 'ms' ? v : v / 1000;
  }
  if (isoStr) {
    const parsed = Date.parse(isoStr.replace(' ', 'T') + (isoStr.endsWith('Z') ? '' : 'Z'));
    if (Number.isFinite(parsed)) return parsed;
  }
  if (monStr) {
    const parsed = Date.parse(`${monStr} 2026 UTC`);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function parseSlog2(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const records = [];
  let skipped = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;

    const m = line.match(STANDARD_RE);
    if (!m) {
      skipped += 1;
      continue;
    }

    const [, monStr, isoStr, relNum, relUnit, bufSet, pidStr, bufName, codeStr, sevToken, message] = m;
    const severity = SEVERITY_MAP[sevToken.toUpperCase()] || 'INFO';
    const rawMs = parseTimeMs(monStr, isoStr, relNum, relUnit);

    records.push({
      lineNumber: i + 1,
      timestampLabel: monStr || isoStr || `t:${relNum}${relUnit || 'us'}`,
      isRelative: relNum !== undefined,
      rawMs,
      bufferSet: bufSet,
      pid: pidStr ? Number(pidStr) : null,
      bufferName: bufName.replace(/\*$/, ''),
      code: Number(codeStr),
      severity,
      message: message.trim(),
    });
  }

  const absTimes = records.filter((r) => !r.isRelative && r.rawMs !== null).map((r) => r.rawMs);
  const baseMs = absTimes.length ? Math.min(...absTimes) : 0;

  for (const r of records) {
    if (r.rawMs === null) {
      r.offsetUs = 0;
    } else if (r.isRelative) {
      r.offsetUs = Math.round(r.rawMs * 1000);
    } else {
      r.offsetUs = Math.round((r.rawMs - baseMs) * 1000);
    }
  }

  const bySeverity = {};
  const byBuffer = {};
  for (const r of records) {
    bySeverity[r.severity] = (bySeverity[r.severity] || 0) + 1;
    byBuffer[r.bufferSet] = (byBuffer[r.bufferSet] || 0) + 1;
  }

  const criticalOrError = records.filter((r) =>
    ['SHUTDOWN', 'CRITICAL', 'ERROR'].includes(r.severity)
  );

  return {
    totalRecords: records.length,
    skippedLines: skipped,
    bySeverity,
    byBuffer,
    errorCount: criticalOrError.length,
    warningCount: bySeverity.WARNING || 0,
    records,
  };
}

/**
 * Correlate `slog2info` ERROR/CRITICAL/WARNING events with kernel trace anomalies
 * falling within `windowUs` (default 2,000 us).
 */
export function correlateSlog2WithTrace(slogResult, traceResult, windowUs = 2_000) {
  const correlations = [];
  const anomalies = traceResult?.anomalies || [];
  const severeLogs = (slogResult?.records || []).filter((r) =>
    ['SHUTDOWN', 'CRITICAL', 'ERROR', 'WARNING'].includes(r.severity)
  );

  for (const log of severeLogs) {
    const matched = anomalies.filter(
      (a) => Math.abs((a.timeUs ?? 0) - log.offsetUs) <= windowUs
    );
    if (matched.length > 0) {
      correlations.push({
        logLine: log.lineNumber,
        severity: log.severity,
        bufferSet: log.bufferSet,
        pid: log.pid,
        offsetUs: log.offsetUs,
        message: log.message,
        matchedAnomalies: matched.map((a) => ({
          id: a.id,
          kind: a.kind,
          timeUs: a.timeUs,
          deltaUs: Math.round(log.offsetUs - a.timeUs),
        })),
      });
    }
  }

  return correlations;
}
