import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { chromium, type Page } from '@playwright/test';
import { decodeCore } from '../src/tiled/core';
import { createCoreRunner } from '../src/tiled/core-run';
import { readTiled } from '../src/tiled/format';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase B: the tiled traffic is the same
// whatever the page loads or shows. Two tiled pages headless, side by side: one as it opens (the
// demo camera on its tour, the view following it, at x60), the other with the demo camera dragged
// far off, the owner's view elsewhere and moving (so other map tiles load, in another order, and
// other cells activate), at x30. Both pause at the same time (08:05 by default); the worker's hash
// must be the same in both, and the same as the core runner's in node from the same core.
// Phase C2: `--3d touring` or `--3d elsewhere` opens that page in the 3D view (`&view=3d`): the
// touring one's camera follows the demo camera, the other one's wanders as `setView3D`, so the 3D
// tiles stream while the traffic runs.
// Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/tiled-identity.ts \
//     <tiled page url> [--core dist-tiles/luebeck-region/core.bin.gz] [--at 8:05] [--out f.json]
//     [--3d touring|elsewhere]

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const url = args[0];
if (!url?.startsWith('http')) throw new Error('Usage: tiled-identity.ts <tiled page url> [...]');
const corePath = option('core') ?? 'dist-tiles/luebeck-region/core.bin.gz';
const [h, m] = (option('at') ?? '8:05').split(':').map(Number) as [number, number];
const atS = h * 3600 + m * 60;
const in3d = option('3d');
if (in3d && in3d !== 'touring' && in3d !== 'elsewhere') throw new Error('--3d touring|elsewhere');

const t0 = performance.now();
const core = decodeCore(await readTiled(new Uint8Array(readFileSync(corePath))));
const runner = createCoreRunner(core);
runner.warmUp(atS);
const nodeHash = runner.hash();
console.info(
  `node: ${atS} s, hash ${nodeHash} (${((performance.now() - t0) / 1000).toFixed(1)} s)`,
);

const browser = await chromium.launch();
const errors: string[] = [];
async function open(name: string) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
  await page.goto(in3d === name ? `${url!}&view=3d` : url!);
  await page.waitForFunction(() => window.cityflowsTiled?.timeS() != null, null, {
    timeout: 120_000,
  });
  return page;
}
const stats = (page: Page) => page.evaluate(() => window.cityflowsTiled!.stats());

const [touring, elsewhere] = await Promise.all([open('touring'), open('elsewhere')]);
await touring.selectOption('select[aria-label="Speed"]', '60');
await elsewhere.selectOption('select[aria-label="Speed"]', '30');
await elsewhere.evaluate(() => {
  const tiled = window.cityflowsTiled!;
  tiled.setDemoCamera({ x: 6500, y: 5200, heightM: 120, headingDeg: 200, pitchDeg: 35 });
  tiled.setView({ x: -7000, y: 7000 }, 0.12);
});
/** The owner's view of the wandering page, in 2D or 3D (pitch 45, turning). */
const wander = (page: Page, stop: readonly number[], k: number) =>
  page.evaluate(
    ([cx, cy, z, bearing, three]) =>
      three
        ? window.cityflowsTiled!.setView3D({ x: cx!, y: cy! }, z!, 45, bearing)
        : window.cityflowsTiled!.setView({ x: cx!, y: cy! }, z!),
    [...stop, k * 40, in3d === 'elsewhere' ? 1 : 0],
  );
const paused = [touring, elsewhere].map((page) =>
  page.evaluate((s) => window.cityflowsTiled!.pauseAt(s), atS),
);
// The second view wanders while the traffic runs: a pan every two seconds, a different zoom.
const stops = [
  [-7000, 7000, 0.12],
  [6000, -6000, 0.4],
  [0, 0, 0.05],
  [6500, 5200, 1.5],
  [-3000, -8000, 0.3],
] as const;
let k = 0;
let done = false;
void Promise.all(paused).then(() => (done = true));
const seen = { touring: new Set<number>(), elsewhere: new Set<number>() };
while (!done) {
  await wander(elsewhere, stops[k % stops.length]!, k);
  k++;
  for (const [name, page] of [
    ['touring', touring],
    ['elsewhere', elsewhere],
  ] as const)
    for (const c of (await stats(page)).activated) seen[name].add(c);
  await touring.waitForTimeout(2000);
}
await Promise.all(paused);
const result: Record<string, unknown> = { atS, nodeHash, in3d: in3d ?? null };
for (const [name, page] of [
  ['touring', touring],
  ['elsewhere', elsewhere],
] as const) {
  const s = await stats(page);
  const hash = await page.evaluate(() => window.cityflowsTiled!.hash());
  result[name] = {
    hash,
    timeS: s.timeS,
    onRoad: s.onRoad,
    done: s.done,
    activatedOnTheWay: [...seen[name]].sort((a, b) => a - b),
    mapRequests: s.requestOrder.map.length,
    mapOrder: s.requestOrder.map.slice(0, 12),
    cellRequests: s.requestOrder.cells,
    mode: s.mode,
    view3d: s.view3d && {
      near: s.view3d.near,
      far: s.view3d.far,
      requested: s.view3d.requested,
      evicted: s.view3d.evicted,
      geometryMB: s.view3d.geometryMB,
    },
  };
  console.info(
    `${name}: ${s.timeS} s, hash ${hash}, on the road ${s.onRoad}, done ${s.done}; map tiles asked ${s.requestOrder.map.length} (first ${s.requestOrder.map.slice(0, 5).join(' ')}), cells asked ${s.requestOrder.cells.join(' ') || 'none'}`,
  );
}
const a = result.touring as { hash: number };
const b = result.elsewhere as { hash: number };
result.identical = a.hash === b.hash && a.hash === nodeHash;
result.errors = errors.slice(0, 5);
console.info(result.identical ? 'IDENTICAL' : 'DIFFERENT', errors.length ? errors.slice(0, 3) : '');
const out = option('out');
if (out) writeFileSync(out, JSON.stringify(result, null, 1));
await browser.close();
process.exit(result.identical ? 0 : 1);
