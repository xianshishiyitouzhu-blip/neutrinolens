/**
 * NeutrinoLens zero-dependency static workbench server.
 * Serves the strictly allowlisted browser files + `/health` endpoint.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BASE_ROOT = path.resolve(__dirname);

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
});

const ALLOWED_FILES = new Set([
  'index.html',
  'codelab.html',
  'styles.css',
  'src/app.js',
  'src/trace-parser.js',
  'src/ifs-linter.js',
  'src/slog2-parser.js',
  'src/aps-simulator.js',
  'src/samples.js',
  'src/exporters.js',
]);

function sendText(res, status, body, contentType = 'text/plain; charset=utf-8', headOnly = false) {
  const buf = Buffer.from(body, 'utf8');
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': buf.length,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-cache',
  });
  res.end(headOnly ? undefined : buf);
}

export function createServer(rootDir = BASE_ROOT) {
  const resolvedRoot = path.resolve(rootDir);
  const rootPrefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;

  return http.createServer((req, res) => {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendText(res, 405, 'Method Not Allowed', 'text/plain; charset=utf-8', false);
      return;
    }
    const headOnly = method === 'HEAD';

    const rawUrl = String(req.url || '/');
    const qIdx = rawUrl.indexOf('?');
    const rawPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);

    if (rawPath.includes('\0') || /%00/i.test(rawPath)) {
      sendText(res, 403, 'Forbidden', 'text/plain; charset=utf-8', headOnly);
      return;
    }

    let decoded;
    try {
      decoded = decodeURIComponent(rawPath);
    } catch {
      sendText(res, 400, 'Bad Request: malformed URL encoding', 'text/plain; charset=utf-8', headOnly);
      return;
    }

    if (decoded === '/health') {
      sendText(
        res,
        200,
        JSON.stringify({ status: 'ok', service: 'neutrinolens', version: '1.0.0' }),
        'application/json; charset=utf-8',
        headOnly
      );
      return;
    }

    // Reject traversal attempts, backslashes, or dotfile probes explicitly
    if (
      decoded.includes('\0') ||
      decoded.includes('\\') ||
      decoded.split('/').some((seg) => seg === '..' || seg === '.git' || seg.startsWith('.env'))
    ) {
      sendText(res, 403, 'Forbidden', 'text/plain; charset=utf-8', headOnly);
      return;
    }

    const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
    if (!ALLOWED_FILES.has(rel)) {
      sendText(res, 404, 'Not Found', 'text/plain; charset=utf-8', headOnly);
      return;
    }

    const absPath = path.resolve(resolvedRoot, rel);
    if (!absPath.startsWith(rootPrefix)) {
      sendText(res, 403, 'Forbidden', 'text/plain; charset=utf-8', headOnly);
      return;
    }

    fs.readFile(absPath, (err, data) => {
      if (err) {
        sendText(res, 404, 'Not Found', 'text/plain; charset=utf-8', headOnly);
        return;
      }
      const ext = path.extname(absPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': data.length,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-cache',
      });
      res.end(headOnly ? undefined : data);
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT || 3092);
  const host = process.env.HOST || '127.0.0.1';
  const server = createServer();
  server.listen(port, host, () => {
    process.stdout.write(`NeutrinoLens workbench listening at http://${host}:${port}/\n`);
  });
}
