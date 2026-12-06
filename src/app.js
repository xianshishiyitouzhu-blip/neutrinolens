/**
 * NeutrinoLens Browser Workbench Controller.
 * Zero external dependencies — renders inline SVG charts (SMP Gantt & APS comparison)
 * and escapes all untrusted text via `esc()`.
 */

import { analyzeTrace } from './trace-parser.js';
import { lintBuildfile } from './ifs-linter.js';
import { parseSlog2, correlateSlog2WithTrace } from './slog2-parser.js';
import { APS_PRESETS, BANKRUPTCY_POLICIES, simulateAps } from './aps-simulator.js';
import { SAMPLE_TRACES, SAMPLE_BUILDFILES, SAMPLE_SLOG2 } from './samples.js';
import { toSarif, toMarkdownBrief } from './exporters.js';

const PALETTE = [
  '#22d3ee',
  '#34d399',
  '#f59e0b',
  '#a78bfa',
  '#fb7185',
  '#38bdf8',
  '#4ade80',
  '#facc15',
];

const state = {
  traceReport: null,
  ifsReport: null,
  slogReport: null,
  slogCorrelations: [],
  apsConfig: clonePreset(APS_PRESETS[0]),
  apsReport: null,
  exportFmt: 'md',
};

function clonePreset(p) {
  return {
    id: p.id,
    name: p.name,
    windowMs: p.windowMs,
    bankruptcyPolicy: p.bankruptcyPolicy,
    partitions: p.partitions.map((row) => ({ ...row })),
  };
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function $(id) {
  return document.getElementById(id);
}

function colorForKey(key, colorMap) {
  if (!colorMap.has(key)) {
    colorMap.set(key, PALETTE[colorMap.size % PALETTE.length]);
  }
  return colorMap.get(key);
}

async function copyText(text, btn) {
  const original = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied!';
  } catch {
    btn.textContent = 'Copy failed';
  }
  setTimeout(() => {
    btn.textContent = original;
  }, 1200);
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bindFileUpload(inputId, targetTextareaId, onLoaded) {
  $(inputId).addEventListener('change', (ev) => {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      $(targetTextareaId).value = String(reader.result || '');
      onLoaded();
    };
    reader.readAsText(file);
    ev.target.value = '';
  });
}

// =========================================================================
// Tabs & Hash Routing
// =========================================================================
function activateTab(tabName) {
  const valid = ['trace', 'ifs', 'slog2', 'aps', 'export'];
  const name = valid.includes(tabName) ? tabName : 'trace';
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === name;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${name}`);
  });
  if (name === 'export') renderExportPreview();
}

function initTabs() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      activateTab(target);
      try {
        history.replaceState(null, '', `#${target}`);
      } catch {
        // Ignore history restriction on sandboxed contexts
      }
    });
  });
  const initialHash = (window.location.hash || '').replace(/^#/, '');
  if (initialHash) activateTab(initialHash);
  window.addEventListener('hashchange', () => {
    const h = (window.location.hash || '').replace(/^#/, '');
    if (h) activateTab(h);
  });
}

// =========================================================================
// Tab 1: Kernel Trace Analyzer
// =========================================================================
function renderGanttSvg(report) {
  const wrap = $('trace-gantt');
  const legend = $('trace-legend');
  const scaleNote = $('trace-scale-note');

  if (!report.segments.length || !report.cpus.length) {
    wrap.innerHTML = '<div class="muted" style="padding:16px;">No CPU <code>THRUNNING</code> segments found in this trace.</div>';
    legend.innerHTML = '';
    scaleNote.textContent = '';
    return;
  }

  const dur = Math.max(1, report.durationUs);
  const labelW = 78;
  const chartW = 860;
  const padR = 24;
  const totalW = labelW + chartW + padR;
  const rowH = 42;
  const topPad = 26;
  const bottomPad = 28;
  const totalH = topPad + report.cpus.length * rowH + bottomPad;

  const xOf = (us) => labelW + (us / dur) * chartW;
  const colorMap = new Map();
  const labelByKey = new Map();
  for (const seg of report.segments) {
    colorForKey(seg.key, colorMap);
    labelByKey.set(seg.key, `${seg.label} (p${seg.priority})`);
  }

  const ticks = 6;
  let gridSvg = '';
  for (let i = 0; i <= ticks; i++) {
    const us = Math.round((dur * i) / ticks);
    const x = xOf(us).toFixed(1);
    gridSvg += `<line x1="${x}" y1="${topPad - 4}" x2="${x}" y2="${totalH - bottomPad}" stroke="#1c354c" stroke-dasharray="3,3" />`;
    gridSvg += `<text x="${x}" y="${totalH - 8}" text-anchor="middle" fill="#8fb0c7" font-size="10.5" font-family="ui-monospace,monospace">${us} µs</text>`;
  }

  let rowsSvg = '';
  report.cpus.forEach((cpu, rowIdx) => {
    const y = topPad + rowIdx * rowH;
    rowsSvg += `<rect x="${labelW}" y="${y + 4}" width="${chartW}" height="${rowH - 10}" rx="4" fill="#0b1a29" stroke="#183249" />`;
    rowsSvg += `<text x="${labelW - 10}" y="${y + rowH / 2 + 2}" text-anchor="end" fill="#e6f2fa" font-size="11.5" font-weight="700" font-family="ui-monospace,monospace">CPU:${String(cpu).padStart(2, '0')}</text>`;
  });

  let segsSvg = '';
  for (const seg of report.segments) {
    const rowIdx = report.cpus.indexOf(seg.cpu);
    const y = topPad + rowIdx * rowH + 6;
    const h = rowH - 14;
    const x = xOf(seg.startUs);
    const w = Math.max(2, xOf(seg.endUs) - x);
    const fill = colorMap.get(seg.key);
    const title = `${seg.label} | prio ${seg.priority} | ${seg.startUs}..${seg.endUs} µs (${seg.durationUs} µs)`;
    segsSvg += `<g>`;
    segsSvg += `<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${h}" rx="3" fill="${fill}" fill-opacity="0.88" stroke="#041019" stroke-width="0.8"><title>${esc(title)}</title></rect>`;
    if (w > 54) {
      const shortLbl = seg.label.length > 14 ? `${seg.label.slice(0, 13)}…` : seg.label;
      segsSvg += `<text x="${(x + w / 2).toFixed(1)}" y="${y + h / 2 + 3.5}" text-anchor="middle" fill="#041019" font-size="10" font-weight="700" font-family="ui-monospace,monospace">${esc(shortLbl)}</text>`;
    }
    segsSvg += `</g>`;
  }

  // IRQ overlays
  let irqSvg = '';
  for (const s of report.irqSamples) {
    const rowIdx = report.cpus.indexOf(s.cpu);
    if (rowIdx === -1) continue;
    const y = topPad + rowIdx * rowH + 1;
    const x = xOf(s.startUs);
    const w = Math.max(3, xOf(s.startUs + s.durationUs) - x);
    irqSvg += `<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="5" fill="#f87171"><title>IRQ ${esc(s.irq)} on CPU:${s.cpu}: ${s.durationUs} µs @ ${s.startUs} µs</title></rect>`;
  }

  // Anomaly marker pins
  let pinSvg = '';
  for (const a of report.anomalies) {
    const x = xOf(Math.min(dur, Math.max(0, a.timeUs))).toFixed(1);
    const color = a.severity === 'high' ? '#f87171' : a.severity === 'medium' ? '#f59e0b' : '#22d3ee';
    pinSvg += `<g><line x1="${x}" y1="${topPad - 8}" x2="${x}" y2="${totalH - bottomPad}" stroke="${color}" stroke-width="1.5" stroke-dasharray="4,2" />`;
    pinSvg += `<polygon points="${x},${topPad - 2} ${Number(x) - 5},${topPad - 11} ${Number(x) + 5},${topPad - 11}" fill="${color}"><title>${esc(`${a.id} (${a.kind}) @ ${a.timeUs} µs: ${a.message}`)}</title></polygon></g>`;
  }

  scaleNote.textContent = `Span: 0 – ${report.durationUs} µs • Clock: ${(report.cyclesPerSec / 1e6).toFixed(2)} MHz`;
  wrap.innerHTML = `<svg viewBox="0 0 ${totalW} ${totalH}" width="100%" style="min-width:640px;display:block;" role="img" aria-label="SMP Multi-Core Gantt Execution Timeline">${gridSvg}${rowsSvg}${segsSvg}${irqSvg}${pinSvg}</svg>`;

  const legendItems = [...colorMap.entries()].map(
    ([k, color]) => `<span class="legend-item"><span class="swatch" style="background:${color}"></span>${esc(labelByKey.get(k))}</span>`
  );
  legendItems.push('<span class="legend-item"><span class="swatch" style="background:#f87171"></span>IRQ bar / High anomaly pin</span>');
  legend.innerHTML = legendItems.join('');
}

function runTraceAnalysis() {
  const raw = $('trace-input').value;
  const slowThreshold = Math.max(10, Number($('trace-slow-ipc').value) || 1000);
  const report = analyzeTrace(raw, { slowIpcThresholdUs: slowThreshold });
  state.traceReport = report;

  const highCount = report.anomalies.filter((a) => a.severity === 'high').length;
  const maxIpc = report.ipcTransactions.reduce((m, t) => Math.max(m, t.rttUs), 0);
  const maxIrq = report.irqStats.reduce((m, s) => Math.max(m, s.maxUs), 0);

  $('trace-kpis').innerHTML = [
    { label: 'Events Parsed', value: report.totalEvents, cls: '' },
    { label: 'Capture Span', value: `${report.durationUs} µs`, cls: '' },
    { label: 'Active CPUs', value: report.cpus.length, cls: '' },
    { label: 'Max IPC RTT', value: `${maxIpc} µs`, cls: maxIpc >= slowThreshold ? 'warn' : 'ok' },
    { label: 'Max IRQ Latency', value: `${maxIrq} µs`, cls: maxIrq >= 250 ? 'warn' : 'ok' },
    { label: 'Anomalies', value: report.anomalies.length, cls: highCount > 0 ? 'err' : report.anomalies.length > 0 ? 'warn' : 'ok' },
  ]
    .map(
      (k) => `<div class="kpi"><div class="kpi-label">${esc(k.label)}</div><div class="kpi-value ${k.cls}">${esc(k.value)}</div></div>`
    )
    .join('');

  renderGanttSvg(report);

  $('trace-anomalies').innerHTML =
    report.anomalies.length === 0
      ? '<div class="alert-item ok"><div class="alert-title">✓ CLEAN — Zero real-time anomalies detected</div><div class="alert-rec">No priority inversions, IRQ spikes (&ge;250 µs), slow IPC RTTs, or unreplied messages detected in this capture.</div></div>'
      : report.anomalies
          .map(
            (a) => `<div class="alert-item ${esc(a.severity)}">
              <div class="alert-title">[${esc(a.severity.toUpperCase())}] ${esc(a.id)} • ${esc(a.kind)} @ ${esc(a.timeUs)} µs</div>
              <div>${esc(a.message)}</div>
              <div class="alert-rec"><strong>Recommendation:</strong> ${esc(a.recommendation)}</div>
            </div>`
          )
          .join('');

  $('trace-ipc-table').innerHTML =
    report.ipcSummary.length === 0
      ? '<div class="muted">No completed MsgSend → MsgReply transactions parsed.</div>'
      : `<table><thead><tr><th>Client</th><th>Server</th><th class="mono">Calls</th><th class="mono">Avg µs</th><th class="mono">Max µs</th></tr></thead><tbody>${report.ipcSummary
          .map(
            (e) => `<tr><td class="mono">${esc(e.from)}</td><td class="mono">${esc(e.to)}</td><td class="mono">${e.count}</td><td class="mono">${e.avgUs}</td><td class="mono">${e.maxUs}</td></tr>`
          )
          .join('')}</tbody></table>`;

  $('trace-irq-table').innerHTML =
    report.irqStats.length === 0
      ? '<div class="muted">No INT_ENTR / INT_EXIT pairs parsed.</div>'
      : `<table><thead><tr><th class="mono">IRQ</th><th class="mono">Count</th><th class="mono">p50</th><th class="mono">p95</th><th class="mono">p99</th><th class="mono">Max</th></tr></thead><tbody>${report.irqStats
          .map(
            (s) => `<tr><td class="mono">${esc(s.irq)}</td><td class="mono">${s.count}</td><td class="mono">${s.p50Us}</td><td class="mono">${s.p95Us}</td><td class="mono">${s.p99Us}</td><td class="mono">${s.maxUs}</td></tr>`
          )
          .join('')}</tbody></table>`;

  $('trace-threads-table').innerHTML =
    report.threads.length === 0
      ? '<div class="muted">No thread CPU slices recorded.</div>'
      : `<table><thead><tr><th>Thread</th><th class="mono">Prio</th><th class="mono">Runtime µs</th><th class="mono">CPU %</th><th>Share</th></tr></thead><tbody>${report.threads
          .map(
            (t) => `<tr><td class="mono">${esc(t.label)}</td><td class="mono">${t.priority}</td><td class="mono">${t.runtimeUs}</td><td class="mono">${t.cpuPct}%</td><td><div class="bar-inline"><span style="width:${Math.min(100, t.cpuPct)}%"></span></div></td></tr>`
          )
          .join('')}</tbody></table>`;

  const maxKc = report.kerCalls.reduce((m, k) => Math.max(m, k.count), 1);
  $('trace-kercall-table').innerHTML =
    report.kerCalls.length === 0
      ? '<div class="muted">No KER_CALL events recorded.</div>'
      : `<table><thead><tr><th>Kernel Call</th><th class="mono">Count</th><th>Distribution</th></tr></thead><tbody>${report.kerCalls
          .map(
            (k) => `<tr><td class="mono">${esc(k.name)}</td><td class="mono">${k.count}</td><td><div class="bar-inline"><span style="width:${Math.round((k.count / maxKc) * 100)}%"></span></div></td></tr>`
          )
          .join('')}</tbody></table>`;

  // Refresh slog2 cross-correlations if already loaded
  if ($('slog-input').value.trim()) runSlog2Analysis();
  renderExportPreview();
}

// =========================================================================
// Tab 2: mkifs .build Linter
// =========================================================================
function runIfsLint() {
  const source = $('ifs-input').value;
  const profile = $('ifs-profile').value;
  const report = lintBuildfile(source, { profile });
  state.ifsReport = report;

  const s = report.summary;
  $('ifs-score-card').innerHTML = `
    <div style="display:flex;align-items:center;gap:18px;flex-wrap:wrap;justify-content:space-between;">
      <div style="display:flex;align-items:center;gap:16px;">
        <div class="grade-ring grade-${esc(report.grade)}">${esc(report.grade)}</div>
        <div>
          <div style="font-size:20px;font-weight:800;font-family:var(--mono);">${report.score} / 100 <span class="muted" style="font-size:13px;">(${esc(report.profile)} profile)</span></div>
          <div class="muted">
            Arch: <code>${esc(s.virtualArch)}</code> •
            Kernel: <code>${s.hasInstrKernel ? 'procnto-smp-instr' : 'procnto-smp'}</code> •
            APS module: <code>${s.hasApsModule ? 'enabled' : 'missing'}</code> •
            secpolpush: <code>${s.hasSecpolPush ? 'yes' : 'no'}</code> •
            Payload entries: <code>${s.fileCount}</code>
          </div>
        </div>
      </div>
      <div class="controls">
        <span class="sev-tag sev-error">${report.counts.error} Errors</span>
        <span class="sev-tag sev-warning">${report.counts.warning} Warnings</span>
        <span class="sev-tag sev-info">${report.counts.info} Info</span>
      </div>
    </div>
  `;

  $('ifs-counts-label').textContent = `Partitions: ${s.apsPartitions.join(', ') || 'none'} • Types: ${s.securityTypes.join(', ') || 'none'}`;

  $('ifs-findings-table').innerHTML =
    report.findings.length === 0
      ? '<div class="alert-item ok"><div class="alert-title">✓ PASS — All 12 QNX 8.0 mkifs rules satisfied</div></div>'
      : `<table><thead><tr><th class="mono">Rule</th><th>Severity</th><th class="mono">Line</th><th>Finding</th><th>Remediation</th></tr></thead><tbody>${report.findings
          .map(
            (f) => `<tr>
              <td class="mono">${esc(f.ruleId)}</td>
              <td><span class="sev-tag sev-${esc(f.severity)}">${esc(f.severity)}</span></td>
              <td class="mono">L${f.line}</td>
              <td>${esc(f.message)}</td>
              <td class="muted">${esc(f.fix)}</td>
            </tr>`
          )
          .join('')}</tbody></table>`;

  $('ifs-secpol-out').textContent = report.generatedSecpol;
  renderExportPreview();
}

// =========================================================================
// Tab 3: slog2info Correlator
// =========================================================================
function runSlog2Analysis() {
  const raw = $('slog-input').value;
  const filter = $('slog-sev-filter').value;
  const windowUs = Math.max(1, Number($('slog-window').value) || 2000);
  const slogReport = parseSlog2(raw);
  const correlations = correlateSlog2WithTrace(slogReport, state.traceReport, windowUs);
  state.slogReport = slogReport;
  state.slogCorrelations = correlations;

  $('slog-kpis').innerHTML = [
    { label: 'Total Records', value: slogReport.totalRecords, cls: '' },
    { label: 'Critical / Error', value: slogReport.errorCount, cls: slogReport.errorCount > 0 ? 'err' : 'ok' },
    { label: 'Warnings', value: slogReport.warningCount, cls: slogReport.warningCount > 0 ? 'warn' : 'ok' },
    { label: 'Buffers', value: Object.keys(slogReport.byBuffer).length, cls: '' },
    { label: 'Trace Matches', value: correlations.length, cls: correlations.length > 0 ? 'warn' : 'ok' },
  ]
    .map(
      (k) => `<div class="kpi"><div class="kpi-label">${esc(k.label)}</div><div class="kpi-value ${k.cls}">${esc(k.value)}</div></div>`
    )
    .join('');

  $('slog-corr-list').innerHTML =
    correlations.length === 0
      ? '<div class="alert-item info"><div class="alert-title">No severe slog2 records fell within ±' + esc(windowUs) + ' µs of Tab 1 trace anomalies.</div></div>'
      : correlations
          .map(
            (c) => `<div class="alert-item ${esc(c.severity)}">
              <div class="alert-title">L${c.logLine} [${esc(c.severity)}] ${esc(c.bufferSet)}${c.pid ? `.${c.pid}` : ''} @ ${c.offsetUs} µs</div>
              <div>${esc(c.message)}</div>
              <div class="alert-rec"><strong>Matched trace anomalies:</strong> ${c.matchedAnomalies
                .map((m) => `${esc(m.id)} (${esc(m.kind)}, Δ ${m.deltaUs >= 0 ? '+' : ''}${m.deltaUs} µs)`)
                .join(' • ')}</div>
            </div>`
          )
          .join('');

  const filtered = slogReport.records.filter((r) => {
    if (filter === 'SEVERE') return ['SHUTDOWN', 'CRITICAL', 'ERROR'].includes(r.severity);
    if (filter === 'WARNING') return ['SHUTDOWN', 'CRITICAL', 'ERROR', 'WARNING'].includes(r.severity);
    if (filter === 'INFO') return ['NOTICE', 'INFO', 'DEBUG1', 'DEBUG2'].includes(r.severity);
    return true;
  });

  $('slog-records-table').innerHTML =
    filtered.length === 0
      ? '<div class="muted">No records match the active severity filter.</div>'
      : `<table><thead><tr><th class="mono">Line</th><th class="mono">Timestamp</th><th class="mono">Offset µs</th><th>Buffer Set</th><th class="mono">PID</th><th>Sev</th><th>Message</th></tr></thead><tbody>${filtered
          .map(
            (r) => `<tr>
              <td class="mono">L${r.lineNumber}</td>
              <td class="mono">${esc(r.timestampLabel)}</td>
              <td class="mono">${r.offsetUs}</td>
              <td class="mono">${esc(r.bufferSet)}/${esc(r.bufferName)}</td>
              <td class="mono">${r.pid ?? '—'}</td>
              <td><span class="sev-tag sev-${esc(r.severity)}">${esc(r.severity)}</span></td>
              <td>${esc(r.message)}</td>
            </tr>`
          )
          .join('')}</tbody></table>`;

  renderExportPreview();
}

// =========================================================================
// Tab 4: APS Budget Simulator
// =========================================================================
function renderApsEditor() {
  const rows = state.apsConfig.partitions;
  $('aps-window').value = state.apsConfig.windowMs;
  $('aps-policy').value = state.apsConfig.bankruptcyPolicy;

  $('aps-editor-wrap').innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Partition Name</th>
          <th class="mono">Budget %</th>
          <th class="mono">Critical ms</th>
          <th class="mono">Demand %</th>
          <th class="mono">Crit Demand ms</th>
          <th class="mono">Priority</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map(
            (p, idx) => `<tr>
              <td><input type="text" data-idx="${idx}" data-field="name" value="${esc(p.name)}" style="width:140px;" /></td>
              <td><input type="number" data-idx="${idx}" data-field="budgetPct" value="${p.budgetPct}" min="0" max="100" /></td>
              <td><input type="number" data-idx="${idx}" data-field="criticalMs" value="${p.criticalMs}" min="0" max="400" /></td>
              <td><input type="number" data-idx="${idx}" data-field="demandPct" value="${p.demandPct}" min="0" max="100" /></td>
              <td><input type="number" data-idx="${idx}" data-field="criticalDemandMs" value="${p.criticalDemandMs}" min="0" max="400" /></td>
              <td><input type="number" data-idx="${idx}" data-field="priority" value="${p.priority}" min="1" max="255" /></td>
              <td><button class="btn aps-del" data-del="${idx}" type="button" ${rows.length <= 1 ? 'disabled' : ''}>×</button></td>
            </tr>`
          )
          .join('')}
      </tbody>
    </table>
  `;

  $('aps-editor-wrap').querySelectorAll('input').forEach((inp) => {
    inp.addEventListener('input', () => {
      const idx = Number(inp.dataset.idx);
      const field = inp.dataset.field;
      state.apsConfig.partitions[idx][field] = field === 'name' ? inp.value : Number(inp.value);
      runApsSimulation();
    });
  });

  $('aps-editor-wrap').querySelectorAll('.aps-del').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.apsConfig.partitions.splice(Number(btn.dataset.del), 1);
      renderApsEditor();
      runApsSimulation();
    });
  });
}

function renderApsChart(report) {
  const results = report.results;
  if (!results.length) {
    $('aps-chart').innerHTML = '<div class="muted">No partitions configured.</div>';
    return;
  }

  const padL = 46;
  const padR = 20;
  const padT = 18;
  const padB = 46;
  const groupW = 138;
  const chartW = Math.max(520, results.length * groupW);
  const chartH = 210;
  const totalW = padL + chartW + padR;
  const totalH = padT + chartH + padB;

  const yOf = (pct) => padT + chartH - (Math.min(100, Math.max(0, pct)) / 100) * chartH;

  let grid = '';
  for (const pct of [0, 25, 50, 75, 100]) {
    const y = yOf(pct).toFixed(1);
    grid += `<line x1="${padL}" y1="${y}" x2="${padL + chartW}" y2="${y}" stroke="#1c354c" stroke-dasharray="3,3" />`;
    grid += `<text x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end" fill="#8fb0c7" font-size="10.5" font-family="ui-monospace,monospace">${pct}%</text>`;
  }

  const slotW = chartW / results.length;
  const barW = Math.min(28, (slotW - 28) / 3);
  let bars = '';
  results.forEach((r, i) => {
    const cx = padL + i * slotW + slotW / 2;
    const x0 = cx - barW * 1.5 - 3;
    const items = [
      { val: r.budgetPct, color: '#64748b', label: 'Budget' },
      { val: r.grantedPct, color: '#22d3ee', label: 'APS Granted' },
      { val: r.noApsPct, color: '#f59e0b', label: 'No-APS' },
    ];
    items.forEach((it, j) => {
      const bx = x0 + j * (barW + 3);
      const by = yOf(it.val);
      const bh = Math.max(1, padT + chartH - by);
      bars += `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${it.color}"><title>${esc(r.name)} — ${it.label}: ${it.val}%</title></rect>`;
      if (it.val > 0) {
        bars += `<text x="${(bx + barW / 2).toFixed(1)}" y="${Math.max(12, by - 4).toFixed(1)}" text-anchor="middle" fill="#cfe9f9" font-size="9.5" font-family="ui-monospace,monospace">${Math.round(it.val)}</text>`;
      }
    });
    const lbl = r.name.length > 14 ? `${r.name.slice(0, 13)}…` : r.name;
    bars += `<text x="${cx.toFixed(1)}" y="${totalH - 22}" text-anchor="middle" fill="#e6f2fa" font-size="11" font-weight="700" font-family="ui-monospace,monospace">${esc(lbl)}</text>`;
    bars += `<text x="${cx.toFixed(1)}" y="${totalH - 8}" text-anchor="middle" fill="#8fb0c7" font-size="9.5" font-family="ui-monospace,monospace">p${r.priority} • dem ${r.demandPct}%</text>`;
  });

  $('aps-chart').innerHTML = `<svg viewBox="0 0 ${totalW} ${totalH}" width="100%" style="min-width:520px;display:block;" role="img" aria-label="APS partition comparison chart">${grid}${bars}</svg>`;
}

function runApsSimulation() {
  state.apsConfig.windowMs = Number($('aps-window').value);
  state.apsConfig.bankruptcyPolicy = $('aps-policy').value;
  const report = simulateAps(state.apsConfig);
  state.apsReport = report;

  const valItems = [];
  for (const e of report.validation.errors) {
    valItems.push(`<div class="alert-item error"><div class="alert-title">[ERROR] ${esc(e)}</div></div>`);
  }
  for (const w of report.validation.warnings) {
    valItems.push(`<div class="alert-item warning"><div class="alert-title">[WARNING] ${esc(w)}</div></div>`);
  }
  for (const b of report.bankruptcies) {
    valItems.push(
      `<div class="alert-item error"><div class="alert-title">[BANKRUPTCY] Partition "${esc(b.partition)}" exhausted critical budget (${b.criticalUsedMs} ms &gt; ${b.criticalBudgetMs} ms)</div><div class="alert-rec">Policy <code>${esc(b.policy)}</code>: ${esc(b.action)}</div></div>`
    );
  }
  $('aps-validation').innerHTML = valItems.join('');

  $('aps-kpis').innerHTML = [
    { label: 'Budget Sum', value: `${report.validation.budgetSum}%`, cls: report.validation.valid ? 'ok' : 'err' },
    { label: 'Total Demand', value: `${report.totalDemandPct}%`, cls: report.overloaded ? 'warn' : 'ok' },
    { label: 'Mode', value: report.overloaded ? 'OVERLOAD' : 'NOMINAL', cls: report.overloaded ? 'warn' : 'ok' },
    { label: 'Idle CPU', value: `${report.idlePct}%`, cls: '' },
    { label: 'Bankruptcies', value: report.bankruptcies.length, cls: report.bankruptcies.length > 0 ? 'err' : 'ok' },
  ]
    .map(
      (k) => `<div class="kpi"><div class="kpi-label">${esc(k.label)}</div><div class="kpi-value ${k.cls}">${esc(k.value)}</div></div>`
    )
    .join('');

  renderApsChart(report);

  $('aps-results-table').innerHTML = `
    <table>
      <thead>
        <tr><th>Partition</th><th class="mono">Budget</th><th class="mono">APS %</th><th class="mono">APS ms</th><th class="mono">No-APS %</th><th class="mono">Saved</th><th>Status</th></tr>
      </thead>
      <tbody>
        ${report.results
          .map(
            (r) => `<tr>
              <td class="mono">${esc(r.name)}</td>
              <td class="mono">${r.budgetPct}%</td>
              <td class="mono">${r.grantedPct}%</td>
              <td class="mono">${r.grantedMs}</td>
              <td class="mono">${r.noApsPct}%</td>
              <td class="mono">${r.savedByApsPct > 0 ? `+${r.savedByApsPct}%` : '—'}</td>
              <td>${
                r.isBankrupt
                  ? '<span class="sev-tag sev-error">BANKRUPT</span>'
                  : r.throttledPct > 0
                    ? `<span class="sev-tag sev-warning">CLAMP -${r.throttledPct}%</span>`
                    : r.slackBonusPct > 0
                      ? `<span class="sev-tag sev-info">+${r.slackBonusPct}% SLACK</span>`
                      : '<span class="sev-tag sev-ok">GUARANTEED</span>'
              }</td>
            </tr>`
          )
          .join('')}
      </tbody>
    </table>
  `;

  $('aps-snippet-out').textContent = report.buildfileSnippet;
  renderExportPreview();
}

// =========================================================================
// Tab 5: CI Exports
// =========================================================================
function buildExportPayload(fmt) {
  if (fmt === 'sarif') {
    return JSON.stringify(
      toSarif({
        ifsReport: state.ifsReport,
        traceReport: state.traceReport,
        buildfileUri: 'qnx8.build',
        traceUri: 'traceprinter.txt',
      }),
      null,
      2
    );
  }
  if (fmt === 'json') {
    return JSON.stringify(
      {
        tool: 'NeutrinoLens',
        version: '1.0.0',
        traceReport: state.traceReport,
        ifsReport: state.ifsReport,
        slogReport: state.slogReport,
        slogCorrelations: state.slogCorrelations,
        apsReport: state.apsReport,
      },
      null,
      2
    );
  }
  return toMarkdownBrief({
    traceReport: state.traceReport,
    ifsReport: state.ifsReport,
    slogReport: state.slogReport,
    apsReport: state.apsReport,
  });
}

function renderExportPreview() {
  const out = $('export-preview');
  if (!out) return;
  out.textContent = buildExportPayload(state.exportFmt);
}

// =========================================================================
// Boot
// =========================================================================
function init() {
  initTabs();

  // Tab 1 bindings
  const loadTracePreset = (id) => {
    const p = SAMPLE_TRACES[id] || SAMPLE_TRACES.adasInversion;
    $('trace-input').value = p.content;
    $('trace-preset-desc').textContent = p.description;
    runTraceAnalysis();
  };
  $('trace-preset').addEventListener('change', (e) => loadTracePreset(e.target.value));
  $('trace-run').addEventListener('click', runTraceAnalysis);
  $('trace-slow-ipc').addEventListener('change', runTraceAnalysis);
  bindFileUpload('trace-file', 'trace-input', runTraceAnalysis);

  // Tab 2 bindings
  const loadIfsPreset = (id) => {
    const p = SAMPLE_BUILDFILES[id] || SAMPLE_BUILDFILES.legacyInsecure;
    $('ifs-input').value = p.content;
    runIfsLint();
  };
  $('ifs-preset').addEventListener('change', (e) => loadIfsPreset(e.target.value));
  $('ifs-profile').addEventListener('change', runIfsLint);
  $('ifs-run').addEventListener('click', runIfsLint);
  $('copy-secpol').addEventListener('click', (e) => copyText($('ifs-secpol-out').textContent, e.currentTarget));
  bindFileUpload('ifs-file', 'ifs-input', runIfsLint);

  // Tab 3 bindings
  $('slog-input').value = SAMPLE_SLOG2;
  $('slog-load-sample').addEventListener('click', () => {
    $('slog-input').value = SAMPLE_SLOG2;
    runSlog2Analysis();
  });
  $('slog-run').addEventListener('click', runSlog2Analysis);
  $('slog-sev-filter').addEventListener('change', runSlog2Analysis);
  $('slog-window').addEventListener('change', runSlog2Analysis);
  bindFileUpload('slog-file', 'slog-input', runSlog2Analysis);

  // Tab 4 bindings
  $('aps-preset').innerHTML = APS_PRESETS.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  $('aps-policy').innerHTML = BANKRUPTCY_POLICIES.map((pol) => `<option value="${esc(pol)}">${esc(pol)}</option>`).join('');
  $('aps-preset').addEventListener('change', (e) => {
    const found = APS_PRESETS.find((p) => p.id === e.target.value) || APS_PRESETS[0];
    state.apsConfig = clonePreset(found);
    renderApsEditor();
    runApsSimulation();
  });
  $('aps-window').addEventListener('input', runApsSimulation);
  $('aps-policy').addEventListener('change', runApsSimulation);
  $('aps-add-row').addEventListener('click', () => {
    state.apsConfig.partitions.push({
      name: `Part${state.apsConfig.partitions.length + 1}`,
      budgetPct: 0,
      criticalMs: 0,
      demandPct: 10,
      priority: 15,
      criticalDemandMs: 0,
    });
    renderApsEditor();
    runApsSimulation();
  });
  $('copy-aps').addEventListener('click', (e) => copyText($('aps-snippet-out').textContent, e.currentTarget));

  // Tab 5 bindings
  document.querySelectorAll('.export-view-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.exportFmt = btn.dataset.fmt;
      renderExportPreview();
    });
  });
  $('copy-export').addEventListener('click', (e) => copyText($('export-preview').textContent, e.currentTarget));
  $('dl-sarif').addEventListener('click', () =>
    downloadFile('neutrinolens.sarif', buildExportPayload('sarif'), 'application/sarif+json')
  );
  $('dl-md').addEventListener('click', () =>
    downloadFile('neutrinolens-report.md', buildExportPayload('md'), 'text/markdown;charset=utf-8')
  );
  $('dl-json').addEventListener('click', () =>
    downloadFile('neutrinolens-bundle.json', buildExportPayload('json'), 'application/json')
  );

  // Initial execution
  loadTracePreset('adasInversion');
  loadIfsPreset('legacyInsecure');
  renderApsEditor();
  runApsSimulation();
  renderExportPreview();
}

init();
