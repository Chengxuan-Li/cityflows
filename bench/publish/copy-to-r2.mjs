// Copies one large public file (an Overture PMTiles release) from an HTTPS address into the R2
// bucket as a multipart upload, part by part, without storing the file on this machine. Resumable:
// the upload id and the parts done are kept in a state file, and a rerun asks R2 which parts it
// holds and sends only the rest. Each part is read by byte range with If-Match on the source's
// ETag (a changed source stops the copy) and checked against the MD5 that R2 returns for it.
// Credentials come from the env file upload-a2.ps1 reads; they are never printed.
//
//   node copy-to-r2.mjs copy   --src <url> --key <bucket key> --env <r2.env> --state <file>
//                              [--part-mib 256] [--streams 6] [--mbps <cap, MB/s>]
//   node copy-to-r2.mjs verify --src <url> --key <bucket key> --env <r2.env> [--samples 200]
//   node copy-to-r2.mjs abort  --key <bucket key> --env <r2.env> --state <file>
import { createHash, createHmac, randomInt } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const [mode, ...rest] = process.argv.slice(2);
const opt = {};
for (let i = 0; i < rest.length; i += 2) opt[rest[i].replace(/^--/, '')] = rest[i + 1];
const UA = 'cityflows-pilot-map/0.1';

function loadEnv(path) {
  const env = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) env[m[1]] = m[2];
  }
  for (const k of [
    'RCLONE_CONFIG_R2_ACCESS_KEY_ID',
    'RCLONE_CONFIG_R2_SECRET_ACCESS_KEY',
    'RCLONE_CONFIG_R2_ENDPOINT',
    'R2_BUCKET',
  ])
    if (!env[k] || env[k].includes('<')) throw new Error(`${k} is not set in the env file`);
  return {
    id: env.RCLONE_CONFIG_R2_ACCESS_KEY_ID,
    secret: env.RCLONE_CONFIG_R2_SECRET_ACCESS_KEY,
    endpoint: env.RCLONE_CONFIG_R2_ENDPOINT.replace(/\/$/, ''),
    bucket: env.R2_BUCKET,
  };
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
const enc = (s) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** One signed request to R2 (S3 API, SigV4, region auto). */
async function r2(cred, method, key, { query = {}, body, headers = {} } = {}) {
  const url = new URL(`${cred.endpoint}/${cred.bucket}/${key.split('/').map(enc).join('/')}`);
  const q = Object.entries(query)
    .map(([k, v]) => [enc(k), enc(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalQuery = q.map(([k, v]) => `${k}=${v}`).join('&');
  const now = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = now.slice(0, 8);
  const payloadHash = body ? sha256(body) : sha256('');
  const h = { ...headers, host: url.host, 'x-amz-date': now, 'x-amz-content-sha256': payloadHash };
  const names = Object.keys(h)
    .map((k) => k.toLowerCase())
    .sort();
  const lower = Object.fromEntries(
    Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v).trim()]),
  );
  const canonical = [
    method,
    url.pathname,
    canonicalQuery,
    names.map((n) => `${n}:${lower[n]}\n`).join(''),
    names.join(';'),
    payloadHash,
  ].join('\n');
  const scope = `${day}/auto/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', now, scope, sha256(canonical)].join('\n');
  const kSign = hmac(hmac(hmac(hmac(`AWS4${cred.secret}`, day), 'auto'), 's3'), 'aws4_request');
  const signature = createHmac('sha256', kSign).update(toSign).digest('hex');
  delete lower.host;
  lower.authorization = `AWS4-HMAC-SHA256 Credential=${cred.id}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
  const res = await fetch(
    `${url.origin}${url.pathname}${canonicalQuery ? `?${canonicalQuery}` : ''}`,
    { method, headers: lower, body },
  );
  return res;
}

async function retry(what, fn, tries = 6) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      const wait = Math.min(60, 2 ** i) * 1000;
      console.log(`${what}: ${e.message}; retry ${i} in ${wait / 1000} s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

async function sourceHead(src) {
  const res = await fetch(src, { method: 'HEAD', headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`source HEAD ${res.status}`);
  return { size: Number(res.headers.get('content-length')), etag: res.headers.get('etag') };
}

async function sourceRange(src, etag, start, end) {
  const res = await fetch(src, {
    headers: { 'user-agent': UA, range: `bytes=${start}-${end}`, 'if-match': etag },
  });
  if (res.status === 412)
    throw Object.assign(new Error('the source changed (ETag)'), { fatal: true });
  if (res.status !== 206) throw new Error(`source range ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length !== end - start + 1) throw new Error(`source range short: ${buf.length}`);
  return buf;
}

const saveState = (path, state) => {
  writeFileSync(`${path}.new`, JSON.stringify(state, null, 1));
  renameSync(`${path}.new`, path);
};

async function listParts(cred, key, uploadId) {
  const done = new Map();
  let marker = '0';
  for (;;) {
    const res = await r2(cred, 'GET', key, {
      query: { uploadId, 'part-number-marker': marker, 'max-parts': '1000' },
    });
    const xml = await res.text();
    if (!res.ok) throw new Error(`ListParts ${res.status} ${xml.slice(0, 200)}`);
    for (const [, part] of xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)) {
      // Each field on its own: R2 lists ETag before PartNumber, and quotes it as &quot;.
      const n = /<PartNumber>(\d+)<\/PartNumber>/.exec(part);
      const etag = /<ETag>([^<]+)<\/ETag>/.exec(part);
      const size = /<Size>(\d+)<\/Size>/.exec(part);
      if (n && etag && size)
        done.set(Number(n[1]), {
          etag: etag[1].replace(/&quot;|"/g, ''),
          size: Number(size[1]),
        });
    }
    const next = /<NextPartNumberMarker>(\d+)</.exec(xml);
    if (!/<IsTruncated>true</.test(xml) || !next) return done;
    marker = next[1];
  }
}

async function copy() {
  const cred = loadEnv(opt.env);
  const src = opt.src;
  const key = opt.key;
  const statePath = opt.state;
  const partSize = Number(opt['part-mib'] ?? 256) * 1024 * 1024;
  const streams = Number(opt.streams ?? 6);
  const capBps = opt.mbps ? Number(opt.mbps) * 1e6 : 0;
  const head = await sourceHead(src);
  let state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : null;
  if (
    state &&
    (state.src !== src || state.key !== key || state.etag !== head.etag || state.size !== head.size)
  )
    throw new Error('the state file is for another source, key or version; abort it first');
  if (!state) {
    const exists = await r2(cred, 'HEAD', key);
    if (exists.status !== 404)
      throw new Error(
        `the key already exists in the bucket (HEAD ${exists.status}); nothing copied`,
      );
    const res = await r2(cred, 'POST', key, {
      query: { uploads: '' },
      headers: {
        'content-type': 'application/octet-stream',
        'cache-control': 'public, max-age=31536000, immutable',
      },
    });
    const xml = await res.text();
    if (!res.ok) throw new Error(`CreateMultipartUpload ${res.status} ${xml.slice(0, 300)}`);
    const uploadId = /<UploadId>([^<]+)</.exec(xml)[1];
    state = {
      src,
      key,
      etag: head.etag,
      size: head.size,
      partSize,
      uploadId,
      started: new Date().toISOString(),
    };
    saveState(statePath, state);
  }
  const parts = Math.ceil(state.size / state.partSize);
  const done = await listParts(cred, key, state.uploadId);
  const todo = [];
  for (let n = 1; n <= parts; n++) {
    const want = Math.min(state.partSize, state.size - (n - 1) * state.partSize);
    if (done.get(n)?.size !== want) todo.push(n);
  }
  console.log(
    `${parts} parts of ${state.partSize / 2 ** 20} MiB; ${parts - todo.length} held by R2, ${todo.length} to send, ${streams} streams`,
  );
  const t0 = Date.now();
  let sent = 0;
  let next = 0;
  const etags = new Map([...done].map(([n, p]) => [n, p.etag]));
  async function lane() {
    while (next < todo.length) {
      const n = todo[next++];
      const start = (n - 1) * state.partSize;
      const end = Math.min(state.size, start + state.partSize) - 1;
      const etag = await retry(`part ${n}`, async () => {
        const buf = await sourceRange(src, state.etag, start, end);
        const md5 = createHash('md5').update(buf).digest();
        const res = await r2(cred, 'PUT', key, {
          query: { partNumber: String(n), uploadId: state.uploadId },
          body: buf,
          headers: { 'content-md5': md5.toString('base64') },
        });
        if (!res.ok)
          throw new Error(`UploadPart ${res.status} ${(await res.text()).slice(0, 200)}`);
        const got = (res.headers.get('etag') ?? '').replace(/"/g, '');
        if (got && got !== md5.toString('hex')) throw new Error(`part ETag ${got} is not its MD5`);
        return got || md5.toString('hex');
      });
      etags.set(n, etag);
      sent += end - start + 1;
      const s = (Date.now() - t0) / 1000;
      console.log(
        `part ${n} done; ${etags.size}/${parts}; ${(sent / 1e6 / s).toFixed(1)} MB/s this run`,
      );
      if (capBps) {
        const ahead = sent / capBps - s;
        if (ahead > 0) await new Promise((r) => setTimeout(r, ahead * 1000));
      }
    }
  }
  await Promise.all(Array.from({ length: streams }, lane));
  const xml = `<CompleteMultipartUpload>${[...etags]
    .sort(([a], [b]) => a - b)
    .map(([n, e]) => `<Part><PartNumber>${n}</PartNumber><ETag>"${e}"</ETag></Part>`)
    .join('')}</CompleteMultipartUpload>`;
  if (etags.size !== parts) throw new Error(`only ${etags.size} of ${parts} parts`);
  const res = await r2(cred, 'POST', key, {
    query: { uploadId: state.uploadId },
    body: xml,
    headers: { 'content-type': 'application/xml' },
  });
  const out = await res.text();
  if (!res.ok || /<Error>/.test(out))
    throw new Error(`CompleteMultipartUpload ${res.status} ${out.slice(0, 300)}`);
  saveState(statePath, { ...state, completed: new Date().toISOString() });
  console.log(`complete: ${key}`);
}

async function verify() {
  const cred = loadEnv(opt.env);
  const head = await sourceHead(opt.src);
  const dst = await r2(cred, 'HEAD', opt.key);
  const size = Number(dst.headers.get('content-length'));
  console.log(
    `size: source ${head.size}, R2 ${size} (${dst.status}); cache-control ${dst.headers.get('cache-control')}`,
  );
  if (size !== head.size) throw new Error('sizes differ');
  // The header and root directory, then random ranges across the file (tiles and directories).
  const ranges = [[0, 16383]];
  for (let i = 0; i < Number(opt.samples ?? 200); i++) {
    const start = randomInt(0, head.size - 65536);
    ranges.push([start, start + randomInt(1024, 65536) - 1]);
  }
  ranges.push([head.size - 65536, head.size - 1]);
  let same = 0;
  for (const [a, b] of ranges) {
    const s = await retry('source', () => sourceRange(opt.src, head.etag, a, b));
    const d = await retry('r2', async () => {
      const res = await r2(cred, 'GET', opt.key, { headers: { range: `bytes=${a}-${b}` } });
      if (res.status !== 206) throw new Error(`R2 range ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    });
    if (s.equals(d)) same++;
    else console.log(`differs: bytes ${a}-${b}`);
  }
  console.log(`ranges equal: ${same}/${ranges.length}`);
  if (same !== ranges.length) process.exitCode = 1;
}

async function abort() {
  const cred = loadEnv(opt.env);
  const state = JSON.parse(readFileSync(opt.state, 'utf8'));
  const res = await r2(cred, 'DELETE', opt.key, { query: { uploadId: state.uploadId } });
  console.log(`abort ${res.status}`);
}

const run = { copy, verify, abort }[mode];
if (!run) {
  console.log('modes: copy, verify, abort');
  process.exit(2);
}
run().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
