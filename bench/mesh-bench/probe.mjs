// TASK-729/730 bench: fetch and decode the sample's variants in Chromium, as the page's decode
// worker pool does (tile-decoder.ts: up to 4 workers, gunzip with DecompressionStream, plain
// arrays handed back). The files are those encode.ts wrote under <out>/upload, served from
// <base> (index.json lists them). For each variant:
// - "line": cold (the browser cache off), every file fetched once, 6 at a time, each decoded in
//   the pool as it arrives: the time to all bytes, and to every mesh usable ("bytes to usable
//   mesh"); `--line` emulates a 50 Mbit/s line with 40 ms more latency (DevTools throttling).
// - "decode": the files in memory, decoded in the pool (4 workers) and on the main thread, the
//   gunzip and the decode timed apart, at each CPU throttling rate of `--cpu` (DevTools
//   Emulation.setCPUThrottlingRate).
// The page is the base's own origin (index.json), the decoders injected: nothing else needs to be
// on the host.
// Usage: node bench/mesh-bench/probe.mjs <base URL> [--line] [--cpu 1,4] [--reps 5]
//   [--variants current,729,730,730q] [--out results.json] [--headed]
//   with PLAYWRIGHT_BROWSERS_PATH set and the meshoptimizer package in --deps (default
//   E:/cl_github/cityflows-scratch/bench-deps).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  const [, value] = args.splice(at, 2);
  return value;
};
const flag = (name) => {
  const at = args.indexOf(name);
  if (at >= 0) args.splice(at, 1);
  return at >= 0;
};
const deps = option('--deps', 'E:/cl_github/cityflows-scratch/bench-deps');
const playwright = option(
  '--playwright',
  'file:///E:/cl_github/cityflows/node_modules/playwright/index.mjs',
);
const rates = option('--cpu', '1,4').split(',').map(Number);
const reps = Number(option('--reps', '5'));
const lineReps = Number(option('--line-reps', '3'));
const only = option('--variants', '');
const outFile = option('--out', '');
const line = flag('--line');
const headed = flag('--headed');
const site = option('--site', '');
const base = args[0]?.replace(/\/$/, '');
if (!base && !site) throw new Error('Usage: probe.mjs <base URL> [--line] [--cpu 1,4]');

const here = dirname(fileURLToPath(import.meta.url));
const strip = (source) => source.replace(/^export \{[^}]*\};?\s*$/gm, '').replace(/^export /gm, '');
const library =
  strip(readFileSync(join(deps, 'node_modules/meshoptimizer/meshopt_decoder.mjs'), 'utf8')) +
  '\n' +
  strip(readFileSync(join(here, 'codec.js'), 'utf8'));

// What a worker (and the main thread) runs: gunzip, decode, the decoded arrays' buffers handed back.
const handler = `
async function gunzipBytes(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function decodeOne(variant, bytes) {
  const t0 = performance.now();
  const raw = await gunzipBytes(bytes);
  const t1 = performance.now();
  const d = variant === 'current' ? decodeCurrent(raw) : variant === '729' ? decode729(raw)
    : decode730(raw, MeshoptDecoder);
  const t2 = performance.now();
  const buffers = new Set();
  const meshes = {};
  for (const [name, mesh] of Object.entries(d.meshes)) {
    meshes[name] = mesh;
    for (const a of Object.values(mesh)) buffers.add(a.buffer);
  }
  return { gunzipMs: t1 - t0, decodeMs: t2 - t1, raw: raw.length, meshes, buffers: [...buffers] };
}
`;
const workerSource = `${library}\n${handler}
self.onmessage = async ({ data }) => {
  await MeshoptDecoder.ready;
  const { id, variant, bytes } = data;
  try {
    const r = await decodeOne(variant, bytes);
    self.postMessage({ id, gunzipMs: r.gunzipMs, decodeMs: r.decodeMs, raw: r.raw, meshes: r.meshes }, r.buffers);
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
MeshoptDecoder.ready.then(() => self.postMessage({ ready: true }));
`;

// In the page: a pool of 4 workers, one request a worker at a time, waiting ones in order.
const pageSetup = `${library}\n${handler}
window.bench = (() => {
  const url = URL.createObjectURL(new Blob([${JSON.stringify(workerSource)}], { type: 'text/javascript' }));
  const workers = [];
  const free = [];
  const waiting = [];
  let nextId = 1;
  const pending = new Map();
  async function start(n) {
    await Promise.all(Array.from({ length: n }, () => new Promise((resolve) => {
      const w = new Worker(url);
      w.onmessage = ({ data }) => {
        if (data.ready) { workers.push(w); free.push(w); return resolve(); }
        const p = pending.get(data.id);
        pending.delete(data.id);
        free.push(w);
        pump();
        data.error ? p.reject(new Error(data.error)) : p.resolve(data);
      };
    })));
  }
  function pump() {
    while (free.length && waiting.length) {
      const w = free.shift();
      const { id, variant, bytes } = waiting.shift();
      w.postMessage({ id, variant, bytes }, [bytes.buffer]);
    }
  }
  const decode = (variant, bytes) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    waiting.push({ id, variant, bytes });
    pump();
  });
  async function fetchAll(files, concurrency, onFile) {
    let at = 0, bytes = 0;
    const out = new Array(files.length);
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (at < files.length) {
        const k = at++;
        const res = await fetch(files[k].url, { cache: 'no-store' });
        if (!res.ok) throw new Error(files[k].url + ': ' + res.status);
        const b = new Uint8Array(await res.arrayBuffer());
        bytes += b.length;
        out[k] = b;
        onFile?.(k, b);
      }
    }));
    return { out, bytes };
  }
  return {
    start,
    async line(files, variant) {
      const t0 = performance.now();
      const decodes = [];
      let fetched = 0;
      const { bytes } = await fetchAll(files, 6, (k, b) => decodes.push(decode(variant, b)));
      fetched = performance.now() - t0;
      const results = await Promise.all(decodes);
      return { bytes, fetchedMs: fetched, usableMs: performance.now() - t0,
        decodeMs: results.reduce((s, r) => s + r.gunzipMs + r.decodeMs, 0) };
    },
    async load(files) { return (await fetchAll(files, 6)).out; },
    async pool(variant, inMemory) {
      const t0 = performance.now();
      const results = await Promise.all(inMemory.map((b) => decode(variant, b.slice())));
      return { wallMs: performance.now() - t0,
        gunzipMs: results.reduce((s, r) => s + r.gunzipMs, 0),
        decodeMs: results.reduce((s, r) => s + r.decodeMs, 0),
        perFile: results.map((r) => r.gunzipMs + r.decodeMs) };
    },
    async main(variant, inMemory) {
      await MeshoptDecoder.ready;
      const t0 = performance.now();
      let gunzipMs = 0, decodeMs = 0;
      const perFile = [];
      for (const b of inMemory) {
        const r = await decodeOne(variant, b);
        gunzipMs += r.gunzipMs; decodeMs += r.decodeMs; perFile.push(r.gunzipMs + r.decodeMs);
      }
      return { wallMs: performance.now() - t0, gunzipMs, decodeMs, perFile };
    },
  };
})();
`;

// `--site <dir>`: the same bench as a static page (<dir>/index.html, files from `?base=`, by
// default ../upload), for a run by hand; then exits.
if (site) {
  const html = `<!doctype html><meta charset="utf-8"><title>Mesh decode bench</title>
<body style="font: 13px monospace; background: #fff; color: #000"><pre id="log">running…</pre>
<script>${pageSetup.replaceAll('</script', '<\\/script')}</script>
<script type="module">
const log = (s) => (document.getElementById('log').textContent += '\\n' + s);
const base = (new URLSearchParams(location.search).get('base') ?? '../upload').replace(/\\/$/, '');
const index = await (await fetch(base + '/index.json', { cache: 'no-store' })).json();
await bench.start(4);
for (const [v, list] of Object.entries(index.variants)) {
  const files = list.map((f) => ({ url: base + '/' + f.path }));
  const l = await bench.line(files, v);
  const m = await bench.load(files);
  await bench.pool(v, m);
  const p = await bench.pool(v, m), q = await bench.main(v, m);
  log(v + ': ' + (l.bytes / 1e6).toFixed(2) + ' MB, fetched ' + l.fetchedMs.toFixed(0) + ' ms, usable ' + l.usableMs.toFixed(0) +
    ' ms; workers ' + (p.gunzipMs + p.decodeMs).toFixed(0) + ' ms, main ' + (q.gunzipMs + q.decodeMs).toFixed(0) + ' ms');
}
log('done');
</script>`;
  const { mkdirSync } = await import('node:fs');
  mkdirSync(site, { recursive: true });
  writeFileSync(join(site, 'index.html'), html);
  console.info(`wrote ${join(site, 'index.html')}`);
  process.exit(0);
}

const { chromium } = await import(playwright);
const browser = await chromium.launch({ channel: 'chromium', headless: !headed });
const context = await browser.newContext();
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
await cdp.send('Network.enable');
await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
const indexUrl = `${base}/index.json`;
const response = await page.goto(indexUrl);
if (!response?.ok()) throw new Error(`${indexUrl}: ${response?.status()}`);
const index = JSON.parse(await response.text());
await page.addScriptTag({ content: pageSetup });
await page.evaluate(() => window.bench.start(4));

const variants = (only ? only.split(',') : Object.keys(index.variants)).filter(
  (v) => index.variants[v],
);
const filesOf = (v) => index.variants[v].map((f) => ({ ...f, url: `${base}/${f.path}` }));
// The same content in every variant: the current files' raw bytes, the per-MB denominator.
const rawMB = index.variants.current.reduce((s, f) => s + f.raw, 0) / 1e6;
const tiles = index.variants.current.length;
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const results = { base, browser: browser.version(), line, tiles, rawMB, variants: {} };
console.info(
  `${browser.version()}, ${tiles} tiles, ${rawMB.toFixed(1)} MB raw (current), base ${base}`,
);

// Line: cold fetch and decode, variants in turn, `lineReps` rounds.
if (line)
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 40,
    downloadThroughput: 50e6 / 8,
    uploadThroughput: 50e6 / 8,
  });
const lineRuns = Object.fromEntries(variants.map((v) => [v, []]));
for (let r = 0; r < lineReps; r++)
  for (const v of variants)
    lineRuns[v].push(
      await page.evaluate(([files, v]) => window.bench.line(files, v), [filesOf(v), v]),
    );
if (line)
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
console.info(
  `\nLine${line ? ' (50 Mbit/s, +40 ms)' : ' (unthrottled)'}: cold, 6 requests at a time, decoded in 4 workers as they arrive; medians of ${lineReps}`,
);
for (const v of variants) {
  const runs = lineRuns[v];
  const m = {
    bytes: runs[0].bytes,
    fetchedMs: median(runs.map((x) => x.fetchedMs)),
    usableMs: median(runs.map((x) => x.usableMs)),
  };
  results.variants[v] = { line: m };
  console.info(
    `${v.padEnd(8)} ${(m.bytes / 1e6).toFixed(2).padStart(6)} MB  all bytes ${m.fetchedMs.toFixed(0).padStart(6)} ms  usable ${m.usableMs.toFixed(0).padStart(6)} ms`,
  );
}

// Decode: in memory, at each CPU rate, the pool and the main thread.
const inMemory = {};
for (const v of variants)
  inMemory[v] = await page.evaluateHandle((files) => window.bench.load(files), filesOf(v));
for (const rate of rates) {
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  console.info(
    `\nDecode at CPU x${rate}: per tile and per MB of raw tile (current), medians of ${reps}`,
  );
  for (const v of variants) {
    const pool = [],
      main = [];
    // A warm-up round each (the wasm compiled, the code optimised), then the timed ones.
    await page.evaluate(([v, m]) => window.bench.pool(v, m), [v, inMemory[v]]);
    await page.evaluate(([v, m]) => window.bench.main(v, m), [v, inMemory[v]]);
    for (let r = 0; r < reps; r++) {
      pool.push(await page.evaluate(([v, m]) => window.bench.pool(v, m), [v, inMemory[v]]));
      main.push(await page.evaluate(([v, m]) => window.bench.main(v, m), [v, inMemory[v]]));
    }
    const summary = (runs) => {
      const work = median(runs.map((x) => x.gunzipMs + x.decodeMs));
      return {
        wallMs: median(runs.map((x) => x.wallMs)),
        gunzipMs: median(runs.map((x) => x.gunzipMs)),
        decodeMs: median(runs.map((x) => x.decodeMs)),
        perTileMs: work / tiles,
        perMBms: work / rawMB,
        maxTileMs: median(runs.map((x) => Math.max(...x.perFile))),
      };
    };
    const s = { pool: summary(pool), main: summary(main) };
    results.variants[v][`cpu${rate}`] = s;
    const show = (x) =>
      `gunzip ${x.gunzipMs.toFixed(0).padStart(5)} + decode ${x.decodeMs.toFixed(0).padStart(5)} ms, ` +
      `${x.perTileMs.toFixed(2).padStart(6)} ms/tile, ${x.perMBms.toFixed(2).padStart(6)} ms/MB, worst tile ${x.maxTileMs.toFixed(1)} ms, wall ${x.wallMs.toFixed(0)} ms`;
    console.info(`${v.padEnd(8)} workers: ${show(s.pool)}`);
    console.info(`${''.padEnd(8)} main:    ${show(s.main)}`);
  }
}
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
if (outFile) writeFileSync(outFile, JSON.stringify(results, null, 1));
await browser.close();
