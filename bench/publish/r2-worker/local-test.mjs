// Runs worker.js locally against a folder standing in for the R2 bucket (a fake TILES binding with
// head/get/range as R2's), behind a Node HTTP server, so the real page can be pointed at it.
// Usage: node local-test.mjs <bucket folder> <port>
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, normalize } from 'node:path';
import { Readable } from 'node:stream';
import worker from './worker.js';

const [dir, port] = process.argv.slice(2);
const fileOf = (key) => {
  const path = normalize(join(dir, key));
  try {
    const s = statSync(path);
    return s.isFile() ? { path, size: s.size, mtime: s.mtimeMs } : null;
  } catch {
    return null;
  }
};
const meta = (key, f) => ({
  key,
  size: f.size,
  httpEtag: `"${f.size.toString(16)}-${Math.round(f.mtime).toString(16)}"`,
  // As the upload stores them: immutable packs, an hour for the page, no-cache for the pointers.
  writeHttpMetadata(h) {
    h.set(
      'Cache-Control',
      /(^|\/)(current|latest)\.json$/.test(key)
        ? 'no-cache'
        : key.startsWith('tiles/')
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=3600',
    );
  },
});
const TILES = {
  async head(key) {
    const f = fileOf(key);
    return f ? meta(key, f) : null;
  },
  async get(key, { range } = {}) {
    const f = fileOf(key);
    if (!f) return null;
    const start = range?.offset ?? 0;
    const end = range ? start + range.length - 1 : f.size - 1;
    const body = Readable.toWeb(createReadStream(f.path, { start, end }));
    return { ...meta(key, f), body, range };
  },
};

// A stand-in for the edge cache (caches.default), which, as Cloudflare's does, keeps the body's
// bytes and drops Content-Encoding.
const stored = new Map();
globalThis.caches = {
  default: {
    async match(url) {
      const hit = stored.get(url);
      return hit
        ? new Response(hit.status === 204 ? null : hit.body, {
            status: hit.status,
            headers: hit.headers,
          })
        : undefined;
    },
    async put(url, response) {
      const headers = new Headers(response.headers);
      headers.delete('Content-Encoding');
      stored.set(url, { status: response.status, headers, body: await response.arrayBuffer() });
    },
  },
};
const ctx = { waitUntil: (p) => p };

createServer(async (req, res) => {
  const request = new Request(`http://127.0.0.1:${port}${req.url}`, {
    method: req.method,
    headers: req.headers,
  });
  const response = await worker.fetch(request, { TILES }, ctx);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) Readable.fromWeb(response.body).pipe(res);
  else res.end();
}).listen(Number(port), '127.0.0.1', () => console.log(`worker on http://127.0.0.1:${port}/`));
