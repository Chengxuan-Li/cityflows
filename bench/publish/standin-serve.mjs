import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase B: the tiles' host, a CDN in
// miniature. Serves the files under <dir> by plain GET (and HEAD), with CORS for any origin, a
// cache lifetime and a content type by extension. The `.gz` files are served as they are
// (application/gzip, no Content-Encoding): the page gunzips them itself. No listing.
// Large regions, Stage 1: byte ranges (one `Range: bytes=a-b` a request, 206), as a CDN serves
// them, for the PMTiles archives of a release's packs; what a release names by its hash (packs,
// traffic, releases) is cached a year as immutable, `current.json` and the manifests not at all.
// It listens on 127.0.0.1 only; a malformed path is a 400, a path out of <dir> a 403.
// Usage: node bench/tiles-serve.mjs <dir> <port>
const [dir, port] = process.argv.slice(2);
if (!dir || !port) throw new Error('Usage: node bench/tiles-serve.mjs <dir> <port>');
const root = resolve(dir);
const types = {
  '.gz': 'application/gzip',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};

const FLAKY = Number(process.env.FLAKY ?? 0);
let refusedCount = 0;
setInterval(() => refusedCount && console.log('refused', refusedCount), 10000).unref();
createServer((req, res) => {
  if (
    FLAKY &&
    req.method === 'GET' &&
    !/.(html|js|css)$/.test(req.url.split('?')[0]) &&
    req.url.includes('/tiles/') &&
    Math.random() < FLAKY
  ) {
    refusedCount++;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.writeHead(429);
    return res.end();
  }
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, HEAD',
      'Access-Control-Allow-Headers': 'Range',
      'Access-Control-Max-Age': '86400',
    });
    return res.end();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD, OPTIONS' });
    return res.end();
  }
  let path;
  try {
    // As the R2 Worker: a path ending in / serves its index.html.
    let pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    path = normalize(join(root, pathname));
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('Bad request');
  }
  // Nothing outside the root, whatever the path's dots or escapes.
  if (!path.startsWith(root + sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('Forbidden');
  }
  let size = -1;
  try {
    const stat = statSync(path);
    if (stat.isFile()) size = stat.size;
  } catch {
    // Not there: 404 below.
  }
  if (size < 0) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  const rel = path.slice(root.length + 1).replaceAll(sep, '/');
  const headers = {
    'Content-Type': types[extname(path)] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, ETag',
    // The manifest names the build; the tiles of a build never change under their name; a
    // release's packs, traffic and releases are named by their hash.
    'Cache-Control': /(^|\/)(packs|traffic|releases)\//.test(rel)
      ? 'public, max-age=31536000, immutable'
      : extname(path) === '.json'
        ? 'no-cache'
        : 'public, max-age=3600',
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (req.headers.range && range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}`, ...headers });
      return res.end();
    }
    res.writeHead(206, {
      ...headers,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${size}`,
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(path, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  if (req.method === 'HEAD') return res.end();
  createReadStream(path).pipe(res);
  // On the loopback only: the tiles are not offered to the network.
}).listen(Number(port), '127.0.0.1', () =>
  console.log(`tiles: ${root} on http://127.0.0.1:${port}/`),
);
