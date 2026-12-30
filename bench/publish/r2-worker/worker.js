// A Cloudflare Worker that serves the CityFlows A2 bucket (R2, bound as TILES) on a workers.dev or
// custom address, in place of the rate-limited r2.dev address. GET and HEAD only; one byte range a
// request (206), as the page reads PMTiles archives; the Cache-Control and Content-Type the upload
// stored with each object; CORS open (the page may sit elsewhere). "/" serves index.html.
const TYPES = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript',
  css: 'text/css',
  json: 'application/json; charset=utf-8',
  webp: 'image/webp',
  png: 'image/png',
  svg: 'image/svg+xml',
  wasm: 'application/wasm',
  woff2: 'font/woff2',
};
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Range',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, ETag',
};

/** The byte range a `Range` header asks of a file of `size` bytes, clamped to it: null when the
 * header asks for none (or one this does not read), 'unsatisfiable' when it starts past the end. */
export function rangeOf(header, size) {
  const m = header && /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start, end;
  if (m[1]) {
    start = +m[1];
    end = m[2] ? Math.min(+m[2], size - 1) : size - 1;
  } else {
    start = Math.max(0, size - +m[2]);
    end = size - 1;
  }
  if (start >= size || end < start) return 'unsatisfiable';
  return { offset: start, length: end - start + 1 };
}

function headersOf(key, object) {
  const headers = new Headers(CORS);
  object.writeHttpMetadata(headers);
  if (!headers.get('Content-Type')) {
    const ext = key.split('.').pop().toLowerCase();
    headers.set('Content-Type', TYPES[ext] ?? 'application/octet-stream');
  }
  headers.set('ETag', object.httpEtag);
  headers.set('Accept-Ranges', 'bytes');
  return headers;
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: {
          ...CORS,
          'Access-Control-Allow-Methods': 'GET, HEAD',
          'Access-Control-Max-Age': '86400',
        },
      });
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return new Response('Method not allowed', {
        status: 405,
        headers: { Allow: 'GET, HEAD, OPTIONS', ...CORS },
      });
    let key;
    try {
      key = decodeURIComponent(new URL(request.url).pathname.slice(1));
    } catch {
      return new Response('Bad path', { status: 400, headers: CORS });
    }
    if (key === '' || key.endsWith('/')) key += 'index.html';
    if (key.split('/').includes('..'))
      return new Response('Bad path', { status: 400, headers: CORS });
    const tile = TILE_ROUTE.exec(key);
    if (tile) return tileRoute(request, env, ctx, tile);

    // The size first (a HEAD of R2: cheap), so a range is clamped before it is read.
    const meta = await env.TILES.head(key);
    if (!meta) return new Response('Not found', { status: 404, headers: CORS });
    const headers = headersOf(key, meta);
    const range = rangeOf(request.headers.get('Range'), meta.size);
    if (range === 'unsatisfiable') {
      headers.set('Content-Range', `bytes */${meta.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (request.method === 'HEAD') {
      headers.set('Content-Length', String(meta.size));
      return new Response(null, { status: 200, headers });
    }
    const object = await env.TILES.get(key, range ? { range } : {});
    if (!object) return new Response('Not found', { status: 404, headers: CORS });
    if (range) {
      headers.set(
        'Content-Range',
        `bytes ${range.offset}-${range.offset + range.length - 1}/${meta.size}`,
      );
      headers.set('Content-Length', String(range.length));
      return new Response(object.body, { status: 206, headers });
    }
    headers.set('Content-Length', String(meta.size));
    return new Response(object.body, { status: 200, headers });
  },
};

// ---------------------------------------------------------------------------------------------
// The tile route: /overture/<release>/<theme>/<z>/<x>/<y> answers one tile of the archive
// overture/<release>/<theme>.pmtiles (PMTiles v3) in one request, the directories read here and
// kept, so the browser makes no directory reads. A release never changes: tiles are cached at
// the edge and in browsers for a year. A tile the archive does not hold answers 204.
const TILE_ROUTE = /^(overture\/\d{4}-\d{2}-\d{2}\.\d+\/[a-z_]+)\/(\d+)\/(\d+)\/(\d+)(?:\.mvt)?$/;
const YEAR = 'public, max-age=31536000, immutable';
const archives = new Map(); // archive key -> Promise<{ header, root, etag }>
const leaves = new Map(); // archive key|offset|length -> Promise<entries>, the oldest dropped
const LEAVES = 512;

async function bytesOf(env, key, offset, length) {
  const object = await env.TILES.get(key, { range: { offset, length } });
  if (!object) throw new Error(`no ${key}`);
  return {
    data: new Uint8Array(await new Response(object.body).arrayBuffer()),
    etag: object.httpEtag,
  };
}

async function inflate(data, compression) {
  if (compression === 1 || compression === 0) return data;
  if (compression !== 2) throw new Error(`compression ${compression} is not read here`);
  const stream = new Response(data).body.pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function u64(view, at) {
  return view.getUint32(at + 4, true) * 2 ** 32 + view.getUint32(at, true);
}

function varint(state) {
  let value = 0;
  for (let shift = 0, factor = 1; ; shift += 7, factor *= 128) {
    const b = state.buf[state.pos++];
    value += (b & 0x7f) * factor;
    if (b < 0x80) return value;
    if (shift > 63) throw new Error('varint too long');
  }
}

function entriesOf(buf) {
  const state = { buf, pos: 0 };
  const n = varint(state);
  const out = [];
  let id = 0;
  for (let i = 0; i < n; i++) {
    id += varint(state);
    out.push({ tileId: id, offset: 0, length: 0, runLength: 1 });
  }
  for (let i = 0; i < n; i++) out[i].runLength = varint(state);
  for (let i = 0; i < n; i++) out[i].length = varint(state);
  for (let i = 0; i < n; i++) {
    const v = varint(state);
    out[i].offset = v === 0 && i > 0 ? out[i - 1].offset + out[i - 1].length : v - 1;
  }
  return out;
}

/** The entry for a tile id: the exact one, or a run or leaf directory that covers it. */
function findEntry(entries, id) {
  let lo = 0;
  let hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const d = id - entries[mid].tileId;
    if (d > 0) lo = mid + 1;
    else if (d < 0) hi = mid - 1;
    else return entries[mid];
  }
  if (hi >= 0 && (entries[hi].runLength === 0 || id - entries[hi].tileId < entries[hi].runLength))
    return entries[hi];
  return null;
}

/** A tile's id in a PMTiles archive (z, then the Hilbert curve). */
function tileIdOf(z, x, y) {
  let id = ((1 << z) * (1 << z) - 1) / 3;
  let n = z - 1;
  let tx = x;
  let ty = y;
  for (let a = 1 << n; a > 0; a >>= 1) {
    const rx = tx & a;
    const ry = ty & a;
    id += ((3 * rx) ^ ry) * (1 << n);
    if (ry === 0) {
      if (rx !== 0) {
        tx = a - 1 - tx;
        ty = a - 1 - ty;
      }
      [tx, ty] = [ty, tx];
    }
    n--;
  }
  return id;
}

function archiveOf(env, key) {
  let found = archives.get(key);
  if (!found) {
    found = (async () => {
      const { data, etag } = await bytesOf(env, key, 0, 16384);
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      if (view.getUint16(0, true) !== 19792 || data[7] !== 3)
        throw new Error(`${key} is not PMTiles v3`);
      const header = {
        rootOffset: u64(view, 8),
        rootLength: u64(view, 16),
        leafOffset: u64(view, 40),
        dataOffset: u64(view, 56),
        internal: data[97],
        compression: data[98],
        type: data[99],
        minZoom: data[100],
        maxZoom: data[101],
      };
      const root = entriesOf(
        await inflate(
          data.slice(header.rootOffset, header.rootOffset + header.rootLength),
          header.internal,
        ),
      );
      return { header, root, etag };
    })();
    archives.set(key, found);
    found.catch(() => archives.delete(key));
  }
  return found;
}

function leafOf(env, key, archive, offset, length) {
  const at = `${key}|${offset}|${length}`;
  let found = leaves.get(at);
  if (found) {
    leaves.delete(at);
    leaves.set(at, found);
    return found;
  }
  found = bytesOf(env, key, archive.header.leafOffset + offset, length).then(({ data }) =>
    inflate(data, archive.header.internal).then(entriesOf),
  );
  leaves.set(at, found);
  found.catch(() => leaves.delete(at));
  if (leaves.size > LEAVES) leaves.delete(leaves.keys().next().value);
  return found;
}

async function tileRoute(request, env, ctx, [, archiveName, zs, xs, ys]) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  // The edge cache keeps a tile's gzip bytes but not its Content-Encoding: it is stored with a
  // marker instead and the header put back on the way out. The key's version leaves behind the
  // entries stored without the marker.
  const cacheKey = new URL(request.url);
  cacheKey.search = '?tile-cache=2';
  if (cache && request.method === 'GET') {
    const hit = await cache.match(cacheKey.href);
    if (hit) {
      if (hit.headers.get('X-Tile-Encoding') !== 'gzip') return hit;
      const headers = new Headers(hit.headers);
      headers.delete('X-Tile-Encoding');
      headers.set('Content-Encoding', 'gzip');
      return new Response(hit.body, { status: hit.status, headers, encodeBody: 'manual' });
    }
  }
  const z = Number(zs);
  const x = Number(xs);
  const y = Number(ys);
  if (z > 26 || x >= 2 ** z || y >= 2 ** z)
    return new Response('No such tile', { status: 400, headers: CORS });
  const key = `${archiveName}.pmtiles`;
  let archive;
  try {
    archive = await archiveOf(env, key);
  } catch (error) {
    return new Response(`Not found: ${error.message}`, { status: 404, headers: CORS });
  }
  const { header } = archive;
  const headers = new Headers(CORS);
  headers.set('Cache-Control', YEAR);
  headers.set(
    'Content-Type',
    header.type === 1 ? 'application/vnd.mapbox-vector-tile' : 'application/octet-stream',
  );
  let found = null;
  if (z >= header.minZoom && z <= header.maxZoom) {
    const id = tileIdOf(z, x, y);
    let entries = archive.root;
    for (let depth = 0; depth <= 3 && entries; depth++) {
      const e = findEntry(entries, id);
      if (!e) break;
      if (e.runLength > 0) {
        found = e;
        break;
      }
      entries = await leafOf(env, key, archive, e.offset, e.length);
    }
  }
  let response;
  let stored;
  if (!found) {
    response = new Response(null, { status: 204, headers });
    stored = response.clone();
  } else {
    const object = await env.TILES.get(key, {
      range: { offset: header.dataOffset + found.offset, length: found.length },
    });
    if (!object) return new Response('Not found', { status: 404, headers: CORS });
    const bytes = await new Response(object.body).arrayBuffer();
    headers.set('ETag', `"${archive.etag.replace(/"/g, '')}-${z}-${x}-${y}"`);
    headers.set('Content-Length', String(bytes.byteLength));
    const kept = new Headers(headers);
    if (header.compression === 2) {
      headers.set('Content-Encoding', 'gzip');
      kept.set('X-Tile-Encoding', 'gzip');
    }
    // The bytes as stored: gzip stays gzip, and the browser opens it (Content-Encoding).
    response = new Response(request.method === 'HEAD' ? null : bytes, {
      status: 200,
      headers,
      encodeBody: 'manual',
    });
    stored = new Response(bytes, { status: 200, headers: kept });
  }
  if (cache && request.method === 'GET' && ctx?.waitUntil)
    ctx.waitUntil(cache.put(cacheKey.href, stored));
  return response;
}
