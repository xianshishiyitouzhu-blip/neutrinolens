/**
 * QNX SDP 8.0 `mkifs` `.build` OS Image Static Linter & Secpol Policy Generator.
 *
 * Implements 12 QNX 8.0 safety, security, and migration rules:
 *   QNX-IFS-001: Missing [virtual=...] image target declaration
 *   QNX-IFS-002: Missing .bootstrap block or startup-* loader
 *   QNX-IFS-003: Missing procnto-smp kernel invocation
 *   QNX-IFS-004: Deprecated QNX 7.x `io-pkt*` stack detected (migrate to QNX 8.0 `io-sock`)
 *   QNX-IFS-005: `sched_aps` used without `[module=aps]` on procnto-smp
 *   QNX-IFS-006: Missing `secpolpush` security policy enforcement
 *   QNX-IFS-007: World-writable `[perms=0777]` / `0666` attribute detected
 *   QNX-IFS-008: Debug daemon (`qconn` / `telnetd` / `sshd`) exposed in IFS image
 *   QNX-IFS-009: Service spawned without security type (`on -T <type>`) or APS partition (`-X aps=...`)
 *   QNX-IFS-010: Uninstrumented kernel (`procnto-smp` vs `procnto-smp-instr`) note for trace profiling
 *   QNX-IFS-011: Duplicate destination file/symlink path in IFS payload
 *   QNX-IFS-012: Missing dynamic linker symlink `/usr/lib/ldqnx-64.so.2`
 */

const SEVERITY_WEIGHT = { error: 22, warning: 10, info: 3 };

export function lintBuildfile(source, options = {}) {
  const mode = options.profile === 'production' ? 'production' : 'development';
  const lines = String(source ?? '').split(/\r?\n/);
  const findings = [];

  let hasVirtual = false;
  let virtualArch = null;
  let hasBootstrap = false;
  let hasStartup = false;
  let hasProcnto = false;
  let hasInstrKernel = false;
  let hasApsModule = false;
  let hasSchedAps = false;
  let hasSecpolPush = false;
  let hasSecpolBin = false;
  let hasLdSymlink = false;
  let hasProcntoBl = false;

  const apsPartitions = new Set();
  const secTypes = new Set();
  const discoveredServices = new Set();
  const targetPaths = new Map(); // destPath -> first line
  const files = [];

  let inBootstrap = false;
  let inScript = false;

  const pushFinding = (ruleId, severity, line, message, fix) => {
    findings.push({ ruleId, severity, line, message, fix });
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i];
    const clean = raw.replace(/#.*$/, '').trim();
    if (!clean) continue;

    // Detect block boundaries
    if (/\.bootstrap\s*=\s*\{/.test(clean)) {
      hasBootstrap = true;
      inBootstrap = true;
    } else if (/\.script\s*=\s*\{/.test(clean)) {
      inScript = true;
    } else if (clean === '}') {
      inBootstrap = false;
      inScript = false;
      continue;
    }

    const virtMatch = clean.match(/\[virtual=([^,\]]+)/i);
    if (virtMatch) {
      hasVirtual = true;
      virtualArch = virtMatch[1].trim();
    }

    if (/\[module=aps\]/i.test(clean)) hasApsModule = true;

    if (/\bstartup-[a-zA-Z0-9_-]+/.test(clean)) hasStartup = true;

    if (/\bprocnto-smp(?:-instr)?\b/.test(clean)) {
      hasProcnto = true;
      if (/\bprocnto-smp-instr\b/.test(clean)) hasInstrKernel = true;
      if (/\s-[a-zA-Z]*b[a-zA-Z]*l\b|\s-bl\b|\s-s\b/.test(clean)) hasProcntoBl = true;
    }

    // QNX 7.x -> QNX 8.0 networking migration check
    if (/\bio-pkt(?:-v[46](?:-hc)?)?\b/.test(clean)) {
      pushFinding(
        'QNX-IFS-004',
        'error',
        lineNo,
        'Legacy QNX 7.x `io-pkt*` networking manager referenced in buildfile.',
        'Replace `io-pkt*` with QNX 8.0 `io-sock` and FreeBSD-compatible `devs-*.so` / `mods-*.so` network drivers.'
      );
    }

    // World-writable permissions check
    const permMatch = clean.match(/\[(?:[^\]]*\s)?perms=0?([0-7]{3,4})/i);
    if (permMatch) {
      const oct = permMatch[1].slice(-3);
      const otherDigit = Number(oct[2]);
      if ((otherDigit & 2) !== 0) {
        pushFinding(
          'QNX-IFS-007',
          'error',
          lineNo,
          `World-writable IFS attribute \`perms=${permMatch[1]}\` violates least-privilege principle.`,
          'Restrict permissions (e.g., `perms=0755` for executables or `perms=0644`/`0640` for config files).'
        );
      }
    }

    if (/\bsecpolpush\b/.test(clean)) hasSecpolPush = true;
    if (/secpol\.bin\b/.test(clean)) hasSecpolBin = true;
    if (/procmgr_symlink\b.*ldqnx-64\.so\.2/.test(clean)) hasLdSymlink = true;

    // sched_aps partition extraction
    const apsMatch = clean.match(/\bsched_aps\s+([A-Za-z_][A-Za-z0-9_-]*)\s+(\d+)/);
    if (apsMatch) {
      hasSchedAps = true;
      apsPartitions.add(apsMatch[1]);
    } else if (/\bsched_aps\s+\d+/.test(clean)) {
      hasSchedAps = true;
      apsPartitions.add('System');
    }

    // Service spawns in .script
    if (inScript) {
      const typeMatch = clean.match(/\s-T\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (typeMatch) secTypes.add(typeMatch[1]);
      const apsSpawn = clean.match(/\s-X\s+aps=([A-Za-z_][A-Za-z0-9_-]*)/);
      if (apsSpawn) apsPartitions.add(apsSpawn[1]);

      // Track background daemon spawns
      if (clean.endsWith('&') && !/^display_msg\b|^waitfor\b|^reopen\b|^procmgr_symlink\b/.test(clean)) {
        const hasType = Boolean(typeMatch);
        const tokens = clean.replace(/&$/, '').trim().split(/\s+/);
        let cmd = tokens[0];
        if (cmd === 'on') {
          // Skip `on` flags (-T x, -X y, -u x, -d, etc.)
          for (let k = 1; k < tokens.length; k++) {
            if (tokens[k] === '-T' || tokens[k] === '-X' || tokens[k] === '-u' || tokens[k] === '-p' || tokens[k] === '-C') {
              k++;
              continue;
            }
            if (tokens[k].startsWith('-')) continue;
            cmd = tokens[k];
            break;
          }
        }
        const baseCmd = cmd.split('/').pop();
        if (baseCmd && !['sh', 'ksh'].includes(baseCmd)) {
          discoveredServices.add(baseCmd);
          if (!hasType && baseCmd !== 'slogger2') {
            pushFinding(
              'QNX-IFS-009',
              'warning',
              lineNo,
              `Background service \`${baseCmd}\` started without an explicit secpol type (\`on -T <type>\`).`,
              `Spawn via \`on -T ${baseCmd.replace(/[^a-z0-9]/gi, '_')}_t ${baseCmd} &\` to confine abilities and path attachments.`
            );
          }
        }
      }

      // Debug daemon checks
      if (/\b(qconn|telnetd|inetd)\b/.test(clean)) {
        const daemon = clean.match(/\b(qconn|telnetd|inetd)\b/)[1];
        pushFinding(
          'QNX-IFS-008',
          mode === 'production' ? 'error' : 'warning',
          lineNo,
          `Debug/remote-access daemon \`${daemon}\` launched during boot (${mode} profile).`,
          'Remove `qconn`/`telnetd` from production IFS images or gate behind authenticated development builds + restricted secpol type.'
        );
      }
    }

    // Track file / symlink entries outside .bootstrap and .script
    if (!inBootstrap && !inScript && !clean.startsWith('.') && !/^\[(?:virtual|image|\+keeplinked|\+script|\+compress)/i.test(clean)) {
      const stripped = clean.replace(/^\[[^\]]+\]\s*/g, '').trim();
      if (stripped && !stripped.includes('{') && !stripped.includes('}')) {
        const dest = stripped.split('=')[0].trim();
        if (dest) {
          files.push({ line: lineNo, entry: clean, dest });
          if (targetPaths.has(dest)) {
            pushFinding(
              'QNX-IFS-011',
              'warning',
              lineNo,
              `Duplicate IFS target path \`${dest}\` (previously declared on line ${targetPaths.get(dest)}).`,
              'Remove the duplicate entry to avoid silent shadowing or bloated `.ifs` image size.'
            );
          } else {
            targetPaths.set(dest, lineNo);
          }
        }
      }
    }
  }

  // Whole-file structural checks
  if (!hasVirtual) {
    pushFinding('QNX-IFS-001', 'error', 1, 'Missing `[virtual=<arch>,...]` header directive.', 'Add `[virtual=x86_64,elf]` or `[virtual=aarch64le,binary]` at top of buildfile.');
  }
  if (!hasBootstrap || !hasStartup) {
    pushFinding('QNX-IFS-002', 'error', 1, 'Missing `.bootstrap` section or board `startup-*` binary.', 'Include `.bootstrap = { startup-x86 ... procnto-smp-instr ... }`.');
  }
  if (!hasProcnto) {
    pushFinding('QNX-IFS-003', 'error', 1, 'Missing QNX 8.0 microkernel invocation (`procnto-smp` or `procnto-smp-instr`).', 'Invoke `procnto-smp-instr` inside `.bootstrap`.');
  }
  if (hasSchedAps && !hasApsModule) {
    pushFinding('QNX-IFS-005', 'error', 1, '`sched_aps` called in `.script`, but `[module=aps]` is missing on `procnto-smp`.', 'Prefix the `procnto-smp*` invocation in `.bootstrap` with `[module=aps]`.');
  }
  if (!hasSecpolPush) {
    pushFinding('QNX-IFS-006', mode === 'production' ? 'error' : 'warning', 1, 'No `secpolpush` security policy enforcement found in `.script`.', 'Compile a policy via `secpolcompile` and call `secpolpush /proc/boot/secpol.bin` early in `.script`.');
  } else if (!hasSecpolBin) {
    pushFinding('QNX-IFS-006', 'warning', 1, '`secpolpush` invoked, but no `secpol.bin` payload file was listed in the IFS.', 'Add `[type=file] /proc/boot/secpol.bin = ./secpol.bin` to the file section.');
  }
  if (hasProcnto && !hasInstrKernel && mode === 'development') {
    pushFinding('QNX-IFS-010', 'info', 1, 'Using non-instrumented `procnto-smp` (kernel tracing disabled).', 'Switch to `procnto-smp-instr` during development/QA to capture `tracelogger` `.kev` traces for NeutrinoLens.');
  }
  if (hasProcnto && hasInstrKernel && mode === 'production') {
    pushFinding('QNX-IFS-010', 'info', 1, 'Instrumented kernel `procnto-smp-instr` selected in production profile.', 'Confirm whether runtime trace instrumentation is desired; switch to `procnto-smp` for minimal overhead.');
  }
  if (!hasLdSymlink) {
    pushFinding('QNX-IFS-012', 'warning', 1, 'Missing `procmgr_symlink` for `/usr/lib/ldqnx-64.so.2`.', 'Add `procmgr_symlink ../../proc/boot/ldqnx-64.so.2 /usr/lib/ldqnx-64.so.2` so 64-bit dynamic binaries resolve cleanly.');
  }

  // Compute 0..100 readiness score
  const penalty = findings.reduce((sum, f) => sum + (SEVERITY_WEIGHT[f.severity] || 0), 0);
  const score = Math.max(0, Math.min(100, 100 - penalty));
  const counts = {
    error: findings.filter((f) => f.severity === 'error').length,
    warning: findings.filter((f) => f.severity === 'warning').length,
    info: findings.filter((f) => f.severity === 'info').length,
  };

  const generatedSecpol = buildStarterSecpol([...discoveredServices], [...secTypes]);

  return {
    profile: mode,
    score,
    grade: score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 55 ? 'C' : 'D',
    summary: {
      virtualArch: virtualArch || 'unknown',
      hasInstrKernel,
      hasApsModule,
      hasSecpolPush,
      hasProcntoBl,
      apsPartitions: [...apsPartitions],
      securityTypes: [...secTypes],
      services: [...discoveredServices],
      fileCount: files.length,
    },
    counts,
    findings,
    generatedSecpol,
  };
}

/**
 * Generate a least-privilege QNX 8.0 `secpolcompile` starter policy file
 * derived from services and `-T` types observed in a `.build` file.
 */
export function buildStarterSecpol(services = [], existingTypes = []) {
  const allTypes = new Set(existingTypes);
  for (const svc of services) {
    if (svc === 'slogger2') allTypes.add('slogger2_t');
    else allTypes.add(`${svc.replace(/[^a-z0-9]/gi, '_')}_t`);
  }
  if (allTypes.size === 0) allTypes.add('app_worker_t');

  const lines = [
    '# Auto-generated QNX SDP 8.0 starter security policy (compile with `secpolcompile`)',
    '# Review capabilities with `secpolgenerate` during integration testing before locking.',
    '',
    'begin_policy',
    '  default_type root_t',
    '',
  ];

  for (const t of [...allTypes].sort()) {
    lines.push(`  type ${t};`);
    if (t.includes('slogger2')) {
      lines.push(`  allow ${t} self:ability { pathspace chroot };`);
      lines.push(`  allow_attach ${t} /dev/slog2;`);
    } else if (t.includes('io_sock') || t.includes('iopkt')) {
      lines.push(`  allow ${t} self:ability { io interrupt mem_phys pathspace };`);
      lines.push(`  allow_attach ${t} /dev/socket;`);
    } else {
      lines.push(`  allow ${t} self:ability { nonroot };`);
      lines.push(`  allow ${t} /dev/slog2:channel connect;`);
    }
    lines.push('');
  }

  lines.push('end_policy');
  return lines.join('\n');
}
