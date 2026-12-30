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
  async fetch(request, env) {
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
