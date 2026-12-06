import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { createServer } from '../server.mjs';
import { SAMPLE_TRACES, SAMPLE_SLOG2 } from '../src/samples.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'neutrinolens.mjs');

function rawHttpRequest(port, method, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: rawPath }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('CLI (bin/neutrinolens.mjs) & static server security', () => {
  it('runs demo, trace --sarif, lint-ifs, slog2, aps, and report subcommands cleanly', () => {
    const demoOut = execFileSync(process.execPath, [CLI_PATH, 'demo'], { encoding: 'utf8' });
    assert.match(demoOut, /NeutrinoLens/);
    assert.match(demoOut, /QNX-RT-001/);
    assert.match(demoOut, /100\/100 \(Grade A\)/);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neutrinolens-test-'));
    try {
      const traceFile = path.join(tmpDir, 'adas.txt');
      const slogFile = path.join(tmpDir, 'slog2.log');
      fs.writeFileSync(traceFile, SAMPLE_TRACES.adasInversion.content, 'utf8');
      fs.writeFileSync(slogFile, SAMPLE_SLOG2, 'utf8');

      const sarifOut = execFileSync(process.execPath, [CLI_PATH, 'trace', traceFile, '--sarif'], { encoding: 'utf8' });
      const sarif = JSON.parse(sarifOut);
      assert.equal(sarif.version, '2.1.0');
      assert.ok(sarif.runs[0].results.some((r) => r.ruleId === 'QNX-RT-001'));

      const buildFile = path.join(REPO_ROOT, 'qnx-target', 'qnx8-qemu-x86_64.build');
      const ifsJson = execFileSync(
        process.execPath,
        [CLI_PATH, 'lint-ifs', buildFile, '--profile', 'production', '--json'],
        { encoding: 'utf8' }
      );
      const ifsReport = JSON.parse(ifsJson);
      assert.equal(ifsReport.counts.error, 0);
      assert.ok(ifsReport.score >= 95);

      const slogJson = execFileSync(
        process.execPath,
        [CLI_PATH, 'slog2', slogFile, '--trace', traceFile, '--window-us', '2000', '--json'],
        { encoding: 'utf8' }
      );
      const slogPayload = JSON.parse(slogJson);
      assert.ok(slogPayload.correlations.length >= 2);

      const apsJson = execFileSync(
        process.execPath,
        [CLI_PATH, 'aps', 'critical-bankruptcy', '--json'],
        { encoding: 'utf8' }
      );
      const apsReport = JSON.parse(apsJson);
      assert.equal(apsReport.bankruptcies.length, 1);

      const reportSarif = execFileSync(
        process.execPath,
        [CLI_PATH, 'report', '--trace', traceFile, '--ifs', buildFile, '--format', 'sarif'],
        { encoding: 'utf8' }
      );
      const combined = JSON.parse(reportSarif);
      assert.equal(combined.version, '2.1.0');
      assert.ok(combined.runs[0].results.length >= 3);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves allowlisted static files with nosniff and enforces 403/404/400/405 guards', async () => {
    const server = createServer(REPO_ROOT);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    try {
      const home = await rawHttpRequest(port, 'GET', '/');
      assert.equal(home.status, 200);
      assert.equal(home.headers['x-content-type-options'], 'nosniff');
      assert.match(home.body, /NeutrinoLens/);

      const codelab = await rawHttpRequest(port, 'GET', '/codelab.html');
      assert.equal(codelab.status, 200);
      assert.match(codelab.body, /QNX 8\.0 Real-Time Diagnostics Codelab/);

      const mod = await rawHttpRequest(port, 'GET', '/src/trace-parser.js');
      assert.equal(mod.status, 200);
      assert.match(mod.headers['content-type'], /javascript/);

      const health = await rawHttpRequest(port, 'GET', '/health');
      assert.equal(health.status, 200);
      assert.equal(JSON.parse(health.body).status, 'ok');

      const traversal = await rawHttpRequest(port, 'GET', '/%2e%2e/package.json');
      assert.equal(traversal.status, 403);

      const gitProbe = await rawHttpRequest(port, 'GET', '/.git/config');
      assert.equal(gitProbe.status, 403);

      const nullProbe = await rawHttpRequest(port, 'GET', '/index.html%00.js');
      assert.equal(nullProbe.status, 403);

      const unallowed = await rawHttpRequest(port, 'GET', '/package.json');
      assert.equal(unallowed.status, 404);

      const badEncoding = await rawHttpRequest(port, 'GET', '/%E0%A4%A');
      assert.equal(badEncoding.status, 400);

      const postMethod = await rawHttpRequest(port, 'POST', '/');
      assert.equal(postMethod.status, 405);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
