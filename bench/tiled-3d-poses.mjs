import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase C2: the 3D view's frame times
// and what it loads at four poses, headless (Chromium's SwiftShader, software GL: the times are
// pessimistic): the region from high, the old town at street height, the airport, and following
// the demo camera's tour. At each pose it waits until the wanted tiles are in (or 90 s), then
// takes the frame times over `--seconds` (60 for the tour) and a screenshot.
// Usage: node bench/tiled-3d-poses.mjs <tiled page url with &view=3d> <out dir> [--seconds 10]
//          [--only overview,oldtown,airport,puppets,demo]
const [url, outDir, ...rest] = process.argv.slice(2);
if (!url || !outDir) throw new Error('Usage: node bench/tiled-3d-poses.mjs <url> <out dir>');
const option = (name) => {
  const at = rest.indexOf(`--${name}`);
  return at < 0 ? undefined : rest[at + 1];
};
const seconds = Number(option('seconds') ?? 10);
const only = option('only')?.split(',');
mkdirSync(outDir, { recursive: true });

// Old town: the Marienkirche; the airport: Lübeck-Blankensee's terminal (the region's local frame,
// x east, y south, from its geo origin 10.7 E, 53.868 N).
const poses = [
  {
    name: 'overview',
    file: '3d-overview.png',
    centre: { x: 0, y: 0 },
    distanceM: 26_000,
    pitch: 55,
    bearing: 0,
  },
  {
    name: 'oldtown',
    file: '3d-oldtown-street.png',
    centre: { x: -950, y: 35 },
    distanceM: 260,
    pitch: 35,
    bearing: 200,
  },
  {
    name: 'airport',
    file: '3d-airport.png',
    centre: { x: 150, y: 6950 },
    distanceM: 1600,
    pitch: 45,
    bearing: 160,
  },
  // The demo camera held low on Schwartauer Allee (its tour at 19 s), the owner's camera close
  // behind it: the activated cells' puppets.
  {
    name: 'puppets',
    file: '3d-puppets-close.png',
    demo: { x: -1703, y: -480, heightM: 60, headingDeg: 32, pitchDeg: 28 },
    centre: { x: -1640, y: -580 },
    distanceM: 200,
    pitch: 35,
    bearing: -32,
  },
  { name: 'demo', file: '3d-demo-follow.png' },
].filter((p) => !only || only.includes(p.name));

const browser = await chromium.launch();

// The main thread's part of a tile's gunzip (DecompressionStream), on an idle page of the same
// origin: each tile's time, and the longest gap a 1 ms heartbeat saw meanwhile (what a frame
// would wait for).
const tiles = new URL(
  new URL(url).searchParams.get('tiles') ?? 'http://localhost:5366/luebeck-region/',
);
const idle = await browser.newPage();
await idle.goto(new URL('/', url).href);
const manifest = await (await fetch(new URL('3d-manifest.json', tiles))).json();
const byBytes = Object.entries(manifest.near).sort((a, b) => b[1].bytes - a[1].bytes);
const sample = [
  ...byBytes.slice(0, 3).map(([k]) => `3d/${k}.bin.gz`),
  ...byBytes.filter((_, i) => i % 50 === 25).map(([k]) => `3d/${k}.bin.gz`),
  ...Object.entries(manifest.far)
    .sort((a, b) => b[1].bytes - a[1].bytes)
    .slice(0, 3)
    .map(([k]) => `far/${k}.bin.gz`),
];
const gunzip = await idle.evaluate(
  async ({ base, paths }) => {
    const out = [];
    for (const path of paths) {
      const bytes = new Uint8Array(await (await fetch(new URL(path, base))).arrayBuffer());
      let last = performance.now(),
        gap = 0,
        on = true;
      const beat = () => {
        const now = performance.now();
        gap = Math.max(gap, now - last);
        last = now;
        if (on) setTimeout(beat, 1);
      };
      setTimeout(beat, 1);
      const t0 = performance.now();
      const raw = await new Response(
        new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),
      ).arrayBuffer();
      const ms = performance.now() - t0;
      on = false;
      out.push({
        path,
        gzKB: Math.round(bytes.byteLength / 1e3),
        rawKB: Math.round(raw.byteLength / 1e3),
        ms: +ms.toFixed(1),
        longestGapMs: +gap.toFixed(1),
      });
    }
    return out;
  },
  { base: tiles.href, paths: sample },
);
await idle.close();
console.log(JSON.stringify({ gunzip }));

const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(url);
// The traffic running (the demo camera is made with the core) and the 3D manifest in.
await page.waitForFunction(
  () => {
    const s = window.cityflowsTiled?.stats();
    return s?.timeS != null && s.camera != null && (s.view3d?.near.wanted ?? 0) > 0;
  },
  null,
  { timeout: 120_000 },
);
const stats = () => page.evaluate(() => window.cityflowsTiled.stats());
/** Until every wanted tile is kept and nothing is in flight, at most `limitS`. */
async function settle(limitS = 90) {
  const t0 = Date.now();
  for (;;) {
    const s = (await stats()).view3d;
    const done =
      s.near.wanted + s.far.wanted > 0 &&
      s.inFlight === 0 &&
      s.near.kept >= s.near.wanted &&
      s.far.kept >= s.far.wanted &&
      s.near.shown >= s.near.wanted;
    if (done || Date.now() - t0 > limitS * 1000)
      return { settledS: (Date.now() - t0) / 1000, done };
    await page.waitForTimeout(500);
  }
}

const results = [];
for (const pose of poses) {
  let settled;
  if (pose.name === 'demo') {
    // Back to the tour, the owner's camera following.
    await page.evaluate(() => window.cityflowsTiled.setDemoCamera(null));
    settled = { settledS: 0, done: true };
  } else {
    if (pose.demo) await page.evaluate((d) => window.cityflowsTiled.setDemoCamera(d), pose.demo);
    await page.evaluate(
      ({ centre, distanceM, pitch, bearing }) =>
        window.cityflowsTiled.setView3D(
          centre,
          900 / (2 * Math.tan(Math.PI / 8) * distanceM),
          pitch,
          bearing,
        ),
      pose,
    );
    settled = await settle();
  }
  const before = await stats();
  await page.evaluate(() => window.cityflowsTiled.resetFrameTimes());
  const span = pose.name === 'demo' ? 60 : seconds;
  let shot = false;
  let most = { puppets: 0 };
  const t0 = Date.now();
  while (Date.now() - t0 < span * 1000) {
    await page.waitForTimeout(1000);
    const s = await stats();
    // The tour's shot: when the most puppets show with the demo camera low (an activated cell,
    // the owner's camera close behind).
    if (pose.name === 'demo' && s.camera.heightM < 130 && s.puppets > most.puppets) {
      most = { puppets: s.puppets, atS: (Date.now() - t0) / 1000, activated: s.activated };
      await page.screenshot({ path: `${outDir}/${pose.file}` });
      shot = true;
    }
  }
  const after = await stats();
  if (!shot) await page.screenshot({ path: `${outDir}/${pose.file}` });
  const v = after.view3d;
  const result = {
    pose: pose.name,
    settled,
    frameMs: v.frameMs,
    near: v.near,
    far: v.far,
    requested: v.requested,
    evicted: v.evicted,
    geometryMB: v.geometryMB,
    triangles: v.triangles,
    calls: v.calls,
    decode: v.decode,
    cars: v.cars,
    puppets: after.puppets,
    mostPuppets: pose.name === 'demo' ? most : undefined,
    camera: v.camera,
    mapTiles: after.map.loaded,
    heapMB: after.heapMB,
    timeS: [before.timeS, after.timeS],
  };
  results.push(result);
  console.log(JSON.stringify(result));
}
writeFileSync(
  `${outDir}/3d-poses.json`,
  JSON.stringify({ url, gunzip, results, errors: errors.slice(0, 5) }, null, 1),
);
if (errors.length) console.log('errors', errors.slice(0, 5));
await browser.close();
