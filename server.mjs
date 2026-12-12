// Static server with byte-counting instrumentation.
//
// Headers are set so that:
//  * the boot HTML + tiny boot script is small enough for first paint,
//  * lazy modules are served with long-lived immutable caching, so a revisit
//    ("复访") re-uses the cached desk code and transfers zero bytes for it.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const PORT = Number(process.env.PORT) || 4173;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

function safeJoin(root, reqPath) {
  const decoded = decodeURIComponent(reqPath.split('?')[0]);
  const norm = path.normalize(decoded).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(root, norm);
  return full.startsWith(root) ? full : null;
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
      return;
    }

    let filePath = safeJoin(ROOT, req.url === '/' ? '/index.html' : req.url);
    if (!filePath) {
      res.writeHead(400); res.end('bad path'); return;
    }

    let info;
    try {
      info = await stat(filePath);
    } catch {
      res.writeHead(404); res.end('not found'); return;
    }
    if (info.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      try { info = await stat(filePath); } catch {
        res.writeHead(404); res.end('not found'); return;
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const type = TYPES[ext] || 'application/octet-stream';
    const headers = { 'content-type': type, 'x-content-type-options': 'nosniff' };

    if (ext === '.js' || ext === '.json') {
      // Immutable for the desk chunk so revisits transfer nothing new.
      headers['cache-control'] = 'public, max-age=31536000, immutable';
    } else {
      headers['cache-control'] = 'no-cache';
    }

    // Expose exact size to the bencher; do not gzip so byte accounting is
    // deterministic across environments.
    headers['x-file-bytes'] = String(info.size);
    headers['content-length'] = String(info.size);

    res.writeHead(200, headers);
    createReadStream(filePath).pipe(res);
  } catch (err) {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end(`server error: ${err.message}`);
  }
});

server.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`subtitle desk on http://127.0.0.1:${PORT}`);
});
