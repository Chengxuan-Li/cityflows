import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase B: the tiles' host, a CDN in
// miniature. Serves the files under <dir> by plain GET (and HEAD), with CORS for any origin, a
// cache lifetime and a content type by extension. The `.gz` files are served as they are
// (application/gzip, no Content-Encoding): the page gunzips them itself. No ranges, no listing.
// Usage: node bench/tiles-serve.mjs <dir> <port>
const [dir, port] = process.argv.slice(2);
if (!dir || !port) throw new Error('Usage: node bench/tiles-serve.mjs <dir> <port>');
const root = resolve(dir);
const types = {
  '.gz': 'application/gzip',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
};

createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, HEAD',
      'Access-Control-Max-Age': '86400',
    });
    return res.end();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD, OPTIONS' });
    return res.end();
  }
  const path = normalize(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  let size = -1;
  try {
    if (path.startsWith(root + sep)) {
      const stat = statSync(path);
      if (stat.isFile()) size = stat.size;
    }
  } catch {
    // Not there: 404 below.
  }
  if (size < 0) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  res.writeHead(200, {
    'Content-Type': types[extname(path)] ?? 'application/octet-stream',
    'Content-Length': size,
    // The manifest names the build; the tiles of a build never change under their name.
    'Cache-Control': extname(path) === '.json' ? 'no-cache' : 'public, max-age=3600',
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(path).pipe(res);
}).listen(Number(port), () => console.log(`tiles: ${root} on http://localhost:${port}/`));
