import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { gunzipSync } from 'node:zlib';
import { chromium, type Page } from '@playwright/test';
import { lonLatToLocal } from '../src/geo/projection';
import type { City } from '../src/schema';
import { gallerySamples } from './gallery-samples';

// The condition gallery's pictures (docs/decisions/2026-12-20-large-regions-plan.md, Stage 2):
// each sample's tiled build and the app's Model view of the same project at the same poses, on
// the GPU (headless Chromium through ANGLE/D3D11, 1600 × 900). Three fixed views round the
// sample's subject (street level, about 300 m up, about 3 km off) and one at each anchor of
// bench/gallery-samples.ts. The tiled page waits at each pose until its wanted tiles are in; the
// app waits a fixed time (its 3D view reports no such state).
// The app is a `vite build --mode test` with the sample projects as fixtures/projects/gallery-<id>
// (so `?city=gallery-<id>` opens one), served by `vite preview`; the tiles by
// bench/tiles-serve.mjs from the builders' --out folder.
// Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/gallery-shots.ts \
//     --app http://localhost:5380/ --tiles http://localhost:5381/ --projects <dir> --out <dir>
//     [--ids a,b] [--only tiled|app]

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const app = option('app') ?? 'http://localhost:5380/';
const tiles = option('tiles') ?? 'http://localhost:5381/';
const projects = option('projects') ?? 'dist-tiles/gallery/projects';
const outDir = option('out') ?? 'dist-tiles/gallery/pictures';
const ids = option('ids')?.split(',');
const only = option('only');

/** Each sample's subject and the bearing the fixed views look from (degrees; 0: the camera south
 * of the subject, looking north; 90: east of it, looking west). */
const subjects: Record<string, { at: [number, number]; bearing: number; what: string }> = {
  'frankfurt-centre': { at: [8.6705, 50.1105], bearing: 255, what: 'the towers from the station' },
  'fra-kreuz': { at: [8.6015, 50.0474], bearing: 200, what: 'the Frankfurter Kreuz' },
  'hoechst-griesheim': { at: [8.5994, 50.0901], bearing: 290, what: 'the barrage and lock' },
  eltville: { at: [8.12, 50.0235], bearing: 0, what: 'the town and the islands from the river' },
  niedernhausen: { at: [8.30493, 50.15673], bearing: 120, what: 'the Theißtalbrücke' },
  feldberg: { at: [8.4568, 50.2318], bearing: 200, what: 'the summit' },
  wetterau: { at: [9.0389, 50.4028], bearing: 200, what: 'the fields and turbines' },
};
const views = [
  { name: 'street', distanceM: 150, pitch: 8 },
  { name: '300m', distanceM: 600, pitch: 30 },
  { name: '3km', distanceM: 3000, pitch: 40 },
];
const zoomFor = (distanceM: number) => 900 / (2 * Math.tan(Math.PI / 8) * distanceM);

type Pose = {
  name: string;
  centre: { x: number; y: number };
  distanceM: number;
  pitch: number;
  bearing: number;
};

function posesOf(id: string): Pose[] {
  const project = JSON.parse(
    gunzipSync(readFileSync(`${projects}/${id}/core.cityflows.json.gz`)).toString('utf8'),
  ) as { city: City };
  const geo = project.city.geo!;
  const local = ([lon, lat]: [number, number]) => lonLatToLocal(geo, { lon, lat });
  const subject = subjects[id]!;
  const sample = gallerySamples.find((s) => s.id === id)!;
  return [
    ...views.map((v) => ({ ...v, centre: local(subject.at), bearing: subject.bearing })),
    ...sample.anchors.map((a, i) => ({
      name: `anchor${i + 1}`,
      centre: local(a.at),
      distanceM: 500,
      pitch: 35,
      bearing: subject.bearing,
    })),
  ];
}

/** `setView3D` at a pose; a page whose main thread stays busy longer than 3 minutes fails the
 * sample rather than the run. */
const setView = (page: Page, pose: Pose) =>
  Promise.race([
    setViewNow(page, pose),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`setView3D at ${pose.name}: no answer`)), 180_000),
    ),
  ]);
const setViewNow = (page: Page, pose: Pose) =>
  page.evaluate(
    ({ centre, zoom, pitch, bearing }) => {
      const w = window as unknown as {
        cityflowsTiled?: { setView3D: (...a: unknown[]) => void };
        cityflows?: { setView3D: (...a: unknown[]) => void };
      };
      (w.cityflowsTiled ?? w.cityflows)!.setView3D(centre, zoom, pitch, bearing);
    },
    {
      centre: pose.centre,
      zoom: zoomFor(pose.distanceM),
      pitch: pose.pitch,
      bearing: pose.bearing,
    },
  );

type TiledStats = {
  timeS: number | null;
  view3d?: {
    near: { shown: number; kept: number; wanted: number; gzMB: number };
    far: { shown: number; kept: number; wanted: number; gzMB: number };
    inFlight: number;
    triangles: number;
    geometryMB: number;
  };
};
const tiledStats = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { cityflowsTiled: { stats: () => TiledStats } }).cityflowsTiled.stats(),
  );

async function tiledShots(page: Page, id: string, poses: Pose[], dir: string) {
  await page.goto(`${app}?city=gallery-${id}&tiled&tiles=${tiles}${id}/&view=3d`);
  await page.waitForFunction(
    () => {
      const s = (
        window as unknown as { cityflowsTiled?: { stats: () => TiledStats } }
      ).cityflowsTiled?.stats();
      return s?.timeS != null && (s.view3d?.near.wanted ?? 0) + (s.view3d?.far.wanted ?? 0) > 0;
    },
    null,
    { timeout: 180_000 },
  );
  // The facades' textures come some seconds after the first tiles: the first pose waits for them
  // (Frankfurt's first street view showed plain walls 8 s in, its windows by 38 s).
  await page.waitForTimeout(30_000);
  const results = [];
  for (const pose of poses) {
    await setView(page, pose);
    const t0 = Date.now();
    let s: TiledStats;
    for (;;) {
      await page.waitForTimeout(500);
      s = await tiledStats(page);
      const v = s.view3d!;
      const done =
        v.inFlight === 0 &&
        v.near.kept >= v.near.wanted &&
        v.far.kept >= v.far.wanted &&
        v.near.shown >= v.near.wanted;
      if ((done && Date.now() - t0 > 3000) || Date.now() - t0 > 90_000) break;
    }
    // The layers and the ground's easing onto the terrain.
    await page.waitForTimeout(4000);
    await page.screenshot({ path: `${dir}/${pose.name}-tiled.png` });
    const v = s.view3d!;
    results.push({
      pose: pose.name,
      settledS: (Date.now() - t0) / 1000,
      near: v.near,
      far: v.far,
      triangles: v.triangles,
      geometryMB: Math.round(v.geometryMB),
    });
  }
  return results;
}

async function appShots(page: Page, id: string, poses: Pose[], dir: string) {
  await page.goto(`${app}?city=gallery-${id}`);
  const button = page.getByRole('button', { name: '3D', exact: true }).first();
  await button.waitFor({ timeout: 300_000 });
  for (const t0 = Date.now(); !(await button.isEnabled());) {
    if (Date.now() - t0 > 300_000) throw new Error('The 3D button stayed disabled');
    await page.waitForTimeout(500);
  }
  await page.evaluate(() =>
    (
      window as unknown as { cityflows: { setModelStyle: (f: object) => Promise<unknown> } }
    ).cityflows.setModelStyle({}),
  );
  await button.click();
  await page.waitForFunction(
    () =>
      (window as unknown as { cityflows: { view3D?: () => unknown } }).cityflows.view3D?.() != null,
    null,
    { timeout: 300_000 },
  );
  // The 3D view marks its canvas complete once the scene round the camera is built.
  const complete = () =>
    page
      .waitForSelector('canvas[data-complete="true"]', { timeout: 300_000 })
      .catch(() => undefined);
  await complete();
  await page.waitForTimeout(5_000);
  for (const pose of poses) {
    await setView(page, pose);
    await page.waitForTimeout(2_000);
    await complete();
    await page.waitForTimeout(8_000);
    await page.screenshot({ path: `${dir}/${pose.name}-app.png` });
  }
}

const browser = await chromium.launch({
  channel: 'chromium',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const summary: Record<string, unknown> = {};
for (const id of ids ?? Object.keys(subjects)) {
  const dir = `${outDir}/${id}`;
  mkdirSync(dir, { recursive: true });
  const poses = posesOf(id);
  const errors: string[] = [];
  const entry: Record<string, unknown> = { poses };
  for (const kind of ['tiled', 'app'] as const) {
    if (only && only !== kind) continue;
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    page.on('pageerror', (e) => errors.push(`${kind} pageerror: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(`${kind} console: ${m.text()}`));
    const t0 = Date.now();
    try {
      if (kind === 'tiled') entry.tiled = await tiledShots(page, id, poses, dir);
      else await appShots(page, id, poses, dir);
    } catch (error) {
      errors.push(`${kind}: ${String(error)}`);
    }
    entry[`${kind}S`] = (Date.now() - t0) / 1000;
    await page.close();
  }
  entry.errors = errors.slice(0, 20);
  summary[id] = entry;
  console.info(JSON.stringify({ id, ...entry, poses: undefined }));
  writeFileSync(`${outDir}/shots${only ? `-${only}` : ''}.json`, JSON.stringify(summary, null, 1));
}
await browser.close();
