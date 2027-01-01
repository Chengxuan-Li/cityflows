// Tallies one visit's requests: by host, by Overture theme and part (header/root, leaf directory,
// tile), and what our Worker would serve under its two routes.
// Usage: node analyse.mjs <visit dir> [<visit dir> ...]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import {
  bytesToHeader,
  readVarint,
  tileIdToZxy,
} from 'file:///E:/cl_github/cityflows-scratch/wt-t4/node_modules/pmtiles/dist/esm/index.js';
import { gunzipSync } from 'node:zlib';

const T4 = 'E:/cl_github/cityflows-scratch/a2/t4';
const THEMES = ['buildings', 'divisions', 'base', 'transportation'];
const headers = Object.fromEntries(
  THEMES.map((t) => {
    const buf = readFileSync(`${T4}/headers/${t}.head`);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return [t, { h: bytesToHeader(ab.slice(0, 127)), ab }];
  }),
);

function deserialize(bytes) {
  const p = { buf: new Uint8Array(bytes), pos: 0 };
  const n = readVarint(p);
  const e = [];
  let last = 0;
  for (let i = 0; i < n; i++) {
    const v = readVarint(p);
    e.push({ tileId: last + v, offset: 0, length: 0, runLength: 1 });
    last += v;
  }
  for (let i = 0; i < n; i++) e[i].runLength = readVarint(p);
  for (let i = 0; i < n; i++) e[i].length = readVarint(p);
  for (let i = 0; i < n; i++) {
    const v = readVarint(p);
    e[i].offset = v === 0 && i > 0 ? e[i - 1].offset + e[i - 1].length : v - 1;
  }
  return e;
}
/** Leaf directories of the buildings archive, read once from Overture's own host and kept. */
const leafCache = `${T4}/headers/buildings-leaves.json`;
const leaves = existsSync(leafCache) ? JSON.parse(readFileSync(leafCache, 'utf8')) : {};
async function leafEntries(offset, length) {
  const key = `${offset}+${length}`;
  if (!leaves[key]) {
    const res = await fetch('https://tiles.overturemaps.org/2026-12-16.0/buildings.pmtiles', {
      headers: {
        range: `bytes=${offset}-${offset + length - 1}`,
        'user-agent': 'cityflows-pilot-map/0.1',
      },
    });
    const raw = Buffer.from(await res.arrayBuffer());
    const h = headers.buildings.h;
    const bytes = h.internalCompression === 2 ? gunzipSync(raw) : raw;
    leaves[key] = deserialize(bytes).map((e) => [e.tileId, e.offset, e.length, e.runLength]);
    writeFileSync(leafCache, JSON.stringify(leaves));
  }
  return leaves[key];
}

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return url.slice(0, 20);
  }
};
const parseRange = (r) => {
  const m = /bytes=(\d+)-(\d+)/.exec(r ?? '');
  return m ? { a: Number(m[1]), b: Number(m[2]) } : undefined;
};

async function analyse(dir) {
  const rows = JSON.parse(readFileSync(`${dir}/requests.json`, 'utf8'));
  const steps = JSON.parse(readFileSync(`${dir}/steps.json`, 'utf8'));
  const groups = new Map();
  const add = (key, row) => {
    const g = groups.get(key) ?? { requests: 0, bytes: 0, failed: 0, statuses: {} };
    g.requests++;
    g.bytes += Math.max(0, row.body ?? 0) + Math.max(0, row.headers ?? 0);
    if (row.failure || (row.status ?? 0) >= 400 || row.status === undefined) g.failed++;
    const s = row.status ?? row.failure ?? '?';
    g.statuses[s] = (g.statuses[s] ?? 0) + 1;
    groups.set(key, g);
  };
  const buildingsTileRanges = [];
  const buildingsReqs = [];
  const byPhase = {};
  for (const row of rows) {
    if (row.url.startsWith('data:') || row.url.startsWith('blob:')) continue;
    const host = hostOf(row.url);
    let key;
    const m = /\/([0-9.-]+)\/(buildings|divisions|base|transportation)\.pmtiles$/.exec(
      new URL(row.url).pathname,
    );
    if (m) {
      const theme = m[2];
      const h = headers[theme].h;
      const r = parseRange(row.range);
      let part = 'other';
      if (r) {
        if (r.a < 16384) part = 'header+root';
        else if (
          r.a >= h.leafDirectoryOffset &&
          r.a < h.leafDirectoryOffset + h.leafDirectoryLength
        )
          part = 'leaf dir';
        else if (r.a >= h.tileDataOffset) part = 'tile';
      }
      const who = host.includes('workers.dev') ? 'our Worker' : 'Overture';
      key = `${who} ${theme} ${part}`;
      if (theme === 'buildings') {
        buildingsReqs.push({ ...row, part });
        if (part === 'tile') buildingsTileRanges.push({ ...r, row });
      }
    } else if (host.startsWith('127.0.0.1')) key = 'page assets (own host)';
    else if (host.includes('openfreemap'))
      key = `OpenFreeMap ${/\.pbf$/.test(row.url) ? 'tiles' : /fonts|\.pbf/.test(row.url) ? 'fonts' : /sprite/.test(row.url) ? 'sprites' : 'json/other'}`;
    else if (host.includes('open-meteo')) key = 'place search (Open-Meteo)';
    else key = `other: ${host}`;
    add(key, row);
    const ph = (byPhase[row.phase] ??= { requests: 0, bytes: 0 });
    ph.requests++;
    ph.bytes += Math.max(0, row.body ?? 0) + Math.max(0, row.headers ?? 0);
  }
  // Tile ids of the buildings ranges: through the leaf directories that the visit read.
  const h = headers.buildings.h;
  const rootBytes = headers.buildings.ab.slice(
    h.rootDirectoryOffset,
    h.rootDirectoryOffset + h.rootDirectoryLength,
  );
  const root = deserialize(
    h.internalCompression === 2 ? gunzipSync(Buffer.from(rootBytes)) : rootBytes,
  );
  const leafRanges = new Set();
  for (const q of buildingsReqs.filter((q) => q.part === 'leaf dir')) {
    const r = parseRange(q.range);
    leafRanges.add(`${r.a - h.leafDirectoryOffset}+${r.b - r.a + 1}`);
  }
  const byOffset = new Map();
  for (const key of leafRanges) {
    const [o, l] = key.split('+').map(Number);
    for (const [tileId, offset, length] of await leafEntries(h.leafDirectoryOffset + o, l)) {
      const list = byOffset.get(offset) ?? [];
      list.push(tileId);
      byOffset.set(offset, list);
    }
  }
  for (const e of root)
    if (e.runLength > 0) byOffset.set(e.offset, [...(byOffset.get(e.offset) ?? []), e.tileId]);
  const tiles = new Map();
  let unknown = 0;
  for (const { a, b } of buildingsTileRanges) {
    const ids = byOffset.get(a - h.tileDataOffset);
    if (!ids) {
      unknown++;
      continue;
    }
    const [z, x, y] = tileIdToZxy(ids[0]);
    const k = `${z}/${x}/${y}`;
    const t = tiles.get(k) ?? { reads: 0, bytes: b - a + 1 };
    t.reads++;
    tiles.set(k, t);
  }
  // Tiles the page's own path asked for (times.features), empty ones among them.
  const asked = new Set();
  for (const f of [
    'report-arrived.json',
    'report-rebuilt.json',
    'report-slider.json',
    'report-app.json',
    'report-pan.json',
  ]) {
    if (!existsSync(`${dir}/${f}`)) continue;
    const r = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
    for (const m of r?.times?.features ?? []) asked.add(m.tile);
  }
  const zooms = {};
  for (const k of tiles.keys()) zooms[k.split('/')[0]] = (zooms[k.split('/')[0]] ?? 0) + 1;
  const withData14 = [...tiles.keys()].filter((k) => k.startsWith('14/'));
  const askedNoData = [...asked].filter((k) => !tiles.has(k));
  const arrived = existsSync(`${dir}/report-arrived.json`)
    ? JSON.parse(readFileSync(`${dir}/report-arrived.json`, 'utf8'))
    : null;
  const t = arrived?.times ?? {};
  const out = {
    dir,
    groups: Object.fromEntries([...groups.entries()].sort()),
    byPhase,
    total: {
      requests: [...groups.values()].reduce((s, g) => s + g.requests, 0),
      bytes: [...groups.values()].reduce((s, g) => s + g.bytes, 0),
    },
    worker: {
      byteRangeRoute: buildingsReqs.length,
      byteRangeParts: buildingsReqs.reduce((o, q) => ((o[q.part] = (o[q.part] ?? 0) + 1), o), {}),
      tileReads: buildingsTileRanges.length,
      distinctTilesWithData: tiles.size,
      tilesByZoom: zooms,
      unknownTileRanges: unknown,
      pageAskedTiles: asked.size,
      pageAskedWithoutData: askedNoData.length,
      tileRouteEstimate: new Set([...tiles.keys(), ...asked]).size,
    },
    times: {
      chosenS: t.chosen / 1000,
      arrivedS: t.arrived / 1000,
      firstS: t.first / 1000,
      fullS: t.full / 1000,
      buildingsAfterArrivalS: t.full && t.arrived ? (t.full - t.arrived) / 1000 : undefined,
      firstAfterArrivalS: t.first && t.arrived ? (t.first - t.arrived) / 1000 : undefined,
      visitTotalS: steps.at(-1)?.at,
    },
    source: arrived?.net,
  };
  writeFileSync(`${dir}/summary.json`, JSON.stringify(out, null, 1));
  const MB = (b) => (b / 1e6).toFixed(2);
  console.log(
    `\n== ${dir}  total ${out.total.requests} req, ${MB(out.total.bytes)} MB, ${out.times.visitTotalS?.toFixed(0)} s`,
  );
  for (const [k, g] of Object.entries(out.groups))
    console.log(
      `${k.padEnd(40)} ${String(g.requests).padStart(5)} req ${MB(g.bytes).padStart(8)} MB  ${JSON.stringify(g.statuses)}`,
    );
  console.log(
    'by phase',
    JSON.stringify(
      Object.fromEntries(
        Object.entries(byPhase).map(([k, v]) => [k, `${v.requests} req ${MB(v.bytes)} MB`]),
      ),
    ),
  );
  console.log('worker', JSON.stringify(out.worker));
  console.log('times', JSON.stringify(out.times));
}

for (const dir of process.argv.slice(2)) await analyse(dir.startsWith('E:') ? dir : `${T4}/${dir}`);
