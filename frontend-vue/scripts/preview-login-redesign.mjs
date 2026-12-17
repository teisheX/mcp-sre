// Loopback-only preview of the candidate build. Never proxies to production.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
const root = fs.realpathSync(
  fileURLToPath(new URL('../../.runtime/login-redesign/candidate', import.meta.url)),
);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1:4176');
    if (url.pathname.startsWith('/api/')) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Prévia visual sem conexão com a API.' }));
      return;
    }
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    let file = path.resolve(root, relative);
    if (file !== root && !file.startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end();
      return;
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      if (path.extname(relative)) {
        res.writeHead(404);
        res.end();
        return;
      }
      file = path.join(root, 'index.html');
    }
    if (!fs.realpathSync(file).startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': types[path.extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    fs.createReadStream(file).pipe(res);
  } catch {
    res.writeHead(400);
    res.end();
  }
});
server.on('error', (error) => {
  console.error(
    `BLOCKED private preview: ${error.code ?? 'unknown'} binding 127.0.0.1:4176. No existing process was stopped.`,
  );
  process.exitCode = 1;
});
server.listen(4176, '127.0.0.1', () => {
  const bound = server.address();
  if (!bound || typeof bound === 'string') throw new Error('Unexpected preview address');
  const report = {
    checkedAt: new Date().toISOString(),
    pid: process.pid,
    host: bound.address,
    port: bound.port,
    origin: `http://${bound.address}:${bound.port}`,
    candidateDirectory: root,
    indexSha256: crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(root, 'index.html')))
      .digest('hex'),
    productionApiConnected: false,
    publishedAssetsChanged: false,
  };
  const receipt = fileURLToPath(
    new URL('../../.runtime/login-redesign/private-preview-start.json', import.meta.url),
  );
  fs.writeFileSync(receipt, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(`BOUND private candidate preview: ${report.origin}/login (visual preview, no production API)`);
});
