/**
 * QNX Neutrino 8.0 Adaptive Partitioning Scheduler (APS) Budget Validator & Simulator.
 *
 * Models QNX 8.0 APS behavior across a configurable averaging window (default 100 ms):
 *  - Normal load: slack CPU from under-utilizing partitions is freely redistributed
 *    to demanding partitions by thread priority (work-conserving!).
 *  - Overload fault (e.g. runaway sensor/HMI loop demanding 100% CPU): every partition
 *    is strictly guaranteed at least its configured minimum budget percentage.
 *  - Critical threads: allowed to exceed normal budget up to `criticalBudgetMs`
 *    inside the window; exceeding triggers bankruptcy policy (`BASIC`, `CANCEL_BUDGET`, `REBOOT`).
 */

export const BANKRUPTCY_POLICIES = Object.freeze([
  'BASIC',
  'CANCEL_BUDGET',
  'LOG_AND_CONTINUE',
  'SYSTEM_REBOOT',
]);

export const APS_PRESETS = Object.freeze([
  {
    id: 'adas-braking-overload',
    name: 'ADAS ECU — Runaway Camera Thread vs Braking Control',
    windowMs: 100,
    bankruptcyPolicy: 'CANCEL_BUDGET',
    partitions: [
      { name: 'System', budgetPct: 15, criticalMs: 4, demandPct: 10, priority: 24, criticalDemandMs: 0 },
      { name: 'BrakeCtrl', budgetPct: 35, criticalMs: 12, demandPct: 32, priority: 63, criticalDemandMs: 2 },
      { name: 'SensorFusion', budgetPct: 25, criticalMs: 6, demandPct: 24, priority: 42, criticalDemandMs: 0 },
      { name: 'CameraInf', budgetPct: 15, criticalMs: 0, demandPct: 95, priority: 30, criticalDemandMs: 0 },
      { name: 'HMI_Diag', budgetPct: 10, criticalMs: 0, demandPct: 18, priority: 14, criticalDemandMs: 0 },
    ],
  },
  {
    id: 'robotics-slack-sharing',
    name: 'Robotics Arm — Slack CPU Redistribution (Nominal)',
    windowMs: 100,
    bankruptcyPolicy: 'BASIC',
    partitions: [
      { name: 'System', budgetPct: 20, criticalMs: 5, demandPct: 8, priority: 20, criticalDemandMs: 0 },
      { name: 'ServoLoop', budgetPct: 40, criticalMs: 10, demandPct: 28, priority: 60, criticalDemandMs: 0 },
      { name: 'PathPlanner', budgetPct: 25, criticalMs: 0, demandPct: 54, priority: 28, criticalDemandMs: 0 },
      { name: 'Telemetry', budgetPct: 15, criticalMs: 0, demandPct: 6, priority: 12, criticalDemandMs: 0 },
    ],
  },
  {
    id: 'critical-bankruptcy',
    name: 'Medical Pump — Critical Budget Bankruptcy Fault',
    windowMs: 100,
    bankruptcyPolicy: 'CANCEL_BUDGET',
    partitions: [
      { name: 'System', budgetPct: 20, criticalMs: 5, demandPct: 12, priority: 22, criticalDemandMs: 0 },
      { name: 'InfusionCtrl', budgetPct: 45, criticalMs: 8, demandPct: 44, priority: 62, criticalDemandMs: 11 },
      { name: 'AlarmUI', budgetPct: 20, criticalMs: 4, demandPct: 18, priority: 35, criticalDemandMs: 0 },
      { name: 'NetSync', budgetPct: 15, criticalMs: 0, demandPct: 60, priority: 15, criticalDemandMs: 0 },
    ],
  },
]);

/**
 * Validate APS partition configuration according to QNX 8.0 rules.
 */
export function validateApsConfig(config) {
  const errors = [];
  const warnings = [];
  const windowMs = Number(config?.windowMs ?? 100);
  const partitions = Array.isArray(config?.partitions) ? config.partitions : [];

  if (!Number.isFinite(windowMs) || windowMs < 8 || windowMs > 400) {
    errors.push(`APS window_size (${windowMs} ms) outside valid QNX 8.0 range [8, 400] ms.`);
  }
  if (partitions.length === 0) {
    errors.push('At least one APS partition (System) must be defined.');
  }
  if (partitions.length > 32) {
    errors.push(`Too many APS partitions (${partitions.length} > max 32).`);
  }

  let budgetSum = 0;
  const names = new Set();
  for (const p of partitions) {
    const name = String(p.name || '').trim();
    if (!name) errors.push('Partition name cannot be empty.');
    if (names.has(name)) errors.push(`Duplicate APS partition name "${name}".`);
    names.add(name);

    const b = Number(p.budgetPct);
    const c = Number(p.criticalMs ?? 0);
    if (!Number.isFinite(b) || b < 0 || b > 100) {
      errors.push(`Partition "${name}" budget (${b}%) must be within [0, 100].`);
    } else {
      budgetSum += b;
    }
    if (!Number.isFinite(c) || c < 0 || c > windowMs) {
      errors.push(`Partition "${name}" critical budget (${c} ms) must be within [0, ${windowMs}].`);
    }
    if (b === 0) {
      warnings.push(`Partition "${name}" has 0% guaranteed budget (free-time only; starves under overload).`);
    }
  }

  if (budgetSum > 100) {
    errors.push(`Total APS budget sum is ${budgetSum}% (MUST equal <= 100% — QNX subtracts child budgets from System).`);
  } else if (budgetSum < 100) {
    warnings.push(`Total APS budget sum is ${budgetSum}% (${100 - budgetSum}% unallocated — implicitly remains in System partition).`);
  }

  return {
    valid: errors.length === 0,
    budgetSum,
    windowMs,
    errors,
    warnings,
  };
}

/**
 * Simulate one QNX 8.0 APS averaging window comparing:
 *  - Guaranteed minimum budgets vs. work-conserving slack redistribution
 *  - Overload isolation when a low-priority partition demands 100% CPU
 *  - Critical-budget consumption and bankruptcy events
 *  - Comparison vs. naive unpartitioned strict-priority scheduling
 */
export function simulateAps(config) {
  const validation = validateApsConfig(config);
  const windowMs = validation.windowMs;
  const policy = BANKRUPTCY_POLICIES.includes(config?.bankruptcyPolicy)
    ? config.bankruptcyPolicy
    : 'BASIC';

  const parts = (config?.partitions || []).map((p) => ({
    name: String(p.name || 'Unnamed'),
    budgetPct: Math.max(0, Number(p.budgetPct) || 0),
    criticalMs: Math.max(0, Number(p.criticalMs) || 0),
    demandPct: Math.max(0, Math.min(100, Number(p.demandPct) || 0)),
    priority: Math.max(1, Math.min(255, Number(p.priority) || 10)),
    criticalDemandMs: Math.max(0, Number(p.criticalDemandMs) || 0),
  }));

  const totalDemandPct = parts.reduce((acc, p) => acc + p.demandPct, 0);
  const overloaded = totalDemandPct > 100;

  // Step 1: Allocate up to each partition's guaranteed budget
  const alloc = new Map();
  const remainingDemand = new Map();
  let usedPct = 0;

  for (const p of parts) {
    const baseGrant = Math.min(p.demandPct, p.budgetPct);
    alloc.set(p.name, baseGrant);
    remainingDemand.set(p.name, Math.max(0, p.demandPct - baseGrant));
    usedPct += baseGrant;
  }

  // Step 2: Redistribute unused slack by highest running thread priority (QNX APS free-time rule)
  let slackPct = Math.max(0, 100 - usedPct);
  const byPrio = [...parts].sort((a, b) => b.priority - a.priority || b.budgetPct - a.budgetPct);
  for (const p of byPrio) {
    if (slackPct <= 0) break;
    const rem = remainingDemand.get(p.name);
    if (rem <= 0) continue;
    const extra = Math.min(rem, slackPct);
    alloc.set(p.name, alloc.get(p.name) + extra);
    remainingDemand.set(p.name, rem - extra);
    slackPct -= extra;
  }

  // Step 3: Compare against unpartitioned FIFO/RR priority scheduling (no APS protection)
  let rawLeft = 100;
  const unpartitioned = new Map();
  for (const p of byPrio) {
    const grant = Math.min(p.demandPct, rawLeft);
    unpartitioned.set(p.name, grant);
    rawLeft -= grant;
  }

  // Step 4: Evaluate bankruptcy & build `sched_aps` mkifs script snippet
  const bankruptcies = [];
  const results = parts.map((p) => {
    const grantedPct = Number((alloc.get(p.name) || 0).toFixed(2));
    const slackBonusPct = Number(Math.max(0, grantedPct - p.budgetPct).toFixed(2));
    const throttledPct = Number(Math.max(0, p.demandPct - grantedPct).toFixed(2));
    const noApsPct = Number((unpartitioned.get(p.name) || 0).toFixed(2));
    const isBankrupt = p.criticalDemandMs > p.criticalMs;
    if (isBankrupt) {
      bankruptcies.push({
        partition: p.name,
        criticalBudgetMs: p.criticalMs,
        criticalUsedMs: p.criticalDemandMs,
        policy,
        action:
          policy === 'CANCEL_BUDGET'
            ? 'Critical status suspended for rest of window; forced back to normal budget'
            : policy === 'SYSTEM_REBOOT'
              ? 'Kernel triggers safety reboot on critical budget exhaustion'
              : 'Event logged to slog2/trace; notified via SIGEV',
      });
    }
    return {
      ...p,
      grantedPct,
      grantedMs: Number(((grantedPct / 100) * windowMs).toFixed(2)),
      slackBonusPct,
      throttledPct,
      noApsPct,
      savedByApsPct: Number(Math.max(0, grantedPct - noApsPct).toFixed(2)),
      guaranteeMet: grantedPct >= Math.min(p.demandPct, p.budgetPct),
      isBankrupt,
    };
  });

  const buildfileLines = [
    '# Generated QNX SDP 8.0 `.script` APS partition setup',
    `# Averaging window: ${windowMs} ms | Bankruptcy policy: ${policy}`,
    ...parts
      .filter((p) => p.name.toLowerCase() !== 'system')
      .map((p) => `sched_aps ${p.name} ${p.budgetPct} ${p.criticalMs}`),
  ];

  return {
    validation,
    windowMs,
    bankruptcyPolicy: policy,
    totalDemandPct: Number(totalDemandPct.toFixed(1)),
    overloaded,
    idlePct: Number(Math.max(0, 100 - results.reduce((s, r) => s + r.grantedPct, 0)).toFixed(2)),
    bankruptcies,
    results,
    buildfileSnippet: buildfileLines.join('\n'),
  };
}
