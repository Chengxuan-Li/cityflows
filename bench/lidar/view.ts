import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { chromium } from '@playwright/test';
import { Box3, Frustum, Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { Class, classify } from '../../src/importers/lidar/classify';
import { readLas } from '../../src/importers/lidar/las';
import { plateau, registration } from '../../src/importers/lidar/roofs';
import { utmToLocal } from '../../src/importers/lidar/utm';
import { compile } from '../../src/network';
import { firstVisual } from '../../src/render/lighting';
import { paintedCity } from '../../src/render/road-paint';
import { cityHeights } from '../../src/render3d/heights';
import { lidarClassKeys } from '../../src/render/debug-settings';
import {
  cityFrame,
  lidarDetail,
  placeLas,
  tileCloud,
  type LidarCloud,
  type PlacedPoints,
} from '../../src/render3d/lidar-points';
import type { ContextAreaFeature } from '../../src/schema';
import { boxRing, readAreas, readMasks, readProject } from './load';

// TASK-585: the LiDAR debug view measured on Ithaca.
//   node --experimental-transform-types --import ./bench/register.ts bench/lidar/view.ts place
//     Placement, in Node with the view's own code (`placeLas`): the survey's ground points against
//     the drawn terrain (the scene's graded ground, `cityHeights`), and the building points
//     against their outlines (the importer's classifier and TASK-580's registration search).
//   node --experimental-transform-types --import ./bench/register.ts bench/lidar/view.ts look
//     The view in the app on the GPU: time to open the five files, frame times and points drawn at
//     each area's overview and close cameras (bench/lidar/look.ts's) with the view on and off, a
//     budget sweep, the project and simulation hashes with the view on and off, screenshots.
// Options: --data <dir> (the LAS files and ithaca/), --project <file>, --out <dir>, --port <n>.
// Everything written is of Ithaca and stays in lidar-data/.

const option = (name: string, fallback: string) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? fallback : process.argv[at + 1]!;
};
const data = option('--data', 'lidar-data');
const projectFile = option('--project', `${data}/ithaca/ithaca-lidar-583.cityflows.json`);
const out = option('--out', 'lidar-data/view');
const port = Number(option('--port', '5585'));
const names = ['downtown', 'cascadilla', 'artsquad', 'fallcreek', 'bellesherman'];
/** TASK-580's registration (shift east, south, m), for the areas it ran on. */
const registered: Record<string, [number, number]> = {
  downtown: [0.26, 0.79],
  cascadilla: [0.56, 0.94],
  artsquad: [-0.02, -0.37],
  fallcreek: [0.25, 0.38],
};

const quantile = (values: ArrayLike<number>, q: number) => {
  const sorted = Float64Array.from(values).sort();
  return sorted.length ? sorted[Math.floor((sorted.length - 1) * q)]! : NaN;
};
const r3 = (v: number) => +v.toFixed(3);
const centreOf = (ring: Vec2[]) => {
  const open = ring.slice(0, -1);
  return {
    x: open.reduce((s, p) => s + p.x, 0) / open.length,
    y: open.reduce((s, p) => s + p.y, 0) / open.length,
  };
};

function place() {
  const { city } = readProject(projectFile);
  const compiled = compile(city);
  if (!compiled.ok) throw new Error('The project does not compile');
  const { terrain } = cityHeights(paintedCity(compiled.compiled), city);
  const masks = readMasks(city, `${data}/ithaca/ithaca-city.osm`);
  const frame = cityFrame(city);
  const features = city.context!.features;
  const parts: PlacedPoints[] = [];
  const report = readAreas().map((area) => {
    const las = readLas(new Uint8Array(readFileSync(`${data}/${area.name}.las`)));
    const t0 = performance.now();
    const placed = placeLas(las, city.geo!, frame);
    const placeMs = performance.now() - t0;
    if (placed.count !== las.count) throw new Error(`${area.name}: points outside the city`);
    parts.push(placed);
    // The view keeps Float32 coordinates: their error against the importer's own placement.
    let roundingM = 0;
    for (let i = 0; i < las.count; i += 97) {
      const p = utmToLocal(18, city.geo!, las.x[i]!, las.y[i]!);
      roundingM = Math.max(roundingM, Math.hypot(p.x - placed.x[i]!, p.y - placed.y[i]!));
    }
    const ring = boxRing(city, area.box);
    const inArea = (i: number) => pointInPolygon({ x: placed.x[i]!, y: placed.y[i]! }, ring);
    // Heights: the survey's ground points against the drawn ground under them.
    const ground: number[] = [];
    for (let i = 0; i < las.count; i++)
      if (las.classification[i] === 2 && inArea(i))
        ground.push(placed.z[i]! - terrain.surfaceAt(placed.x[i]!, placed.y[i]!));
    const within = ground.filter((d) => Math.abs(d) <= 0.3).length / ground.length;
    // Footprints: building points as the importer classifies them, by the view's placement.
    const cloud = {
      count: las.count,
      x: Float64Array.from(placed.x),
      y: Float64Array.from(placed.y),
      z: las.z,
      numberOfReturns: las.numberOfReturns,
      returnNumber: las.returnNumber,
      survey: las.classification,
    };
    const { classes } = classify(cloud, masks);
    const cells = new Map<number, number[]>();
    for (let i = 0; i < las.count; i++) {
      if (classes[i] !== Class.building) continue;
      const k = Math.floor(cloud.x[i]! / 8) * 100003 + Math.floor(cloud.y[i]! / 8);
      let list = cells.get(k);
      if (!list) cells.set(k, (list = []));
      list.push(i);
    }
    const near = (outer: Vec2[]) => {
      const xs = outer.map((p) => p.x),
        ys = outer.map((p) => p.y);
      const found: Vec2[] = [];
      for (let cx = Math.floor((Math.min(...xs) - 3) / 8); cx <= (Math.max(...xs) + 3) / 8; cx++)
        for (let cy = Math.floor((Math.min(...ys) - 3) / 8); cy <= (Math.max(...ys) + 3) / 8; cy++)
          for (const i of cells.get(cx * 100003 + cy) ?? [])
            found.push({ x: cloud.x[i]!, y: cloud.y[i]! });
      return found;
    };
    let summed: { dx: number; dy: number; n: number }[] | undefined;
    let inside = 0,
      total = 0,
      buildings = 0;
    for (const f of features) {
      if (f.kind !== 'area' || f.class !== 'building') continue;
      const outer = (f as ContextAreaFeature).rings[0]!;
      if (!pointInPolygon(centreOf(outer), ring)) continue;
      const points = near(outer);
      const s = registration(outer, points);
      if (s.inside < 50) continue;
      buildings++;
      summed = summed ? summed.map((v, k) => ({ ...v, n: v.n + s.found[k]!.n })) : s.found;
      total += points.length;
      inside += points.filter((p) => pointInPolygon(p, outer)).length;
    }
    const joint = plateau(summed ?? []);
    const row = {
      area: area.name,
      points: las.count,
      placeMs: Math.round(placeMs),
      float32RoundingMm: r3(roundingM * 1000),
      groundPoints: ground.length,
      groundAboveDrawnMedianM: r3(quantile(ground, 0.5)),
      groundAboveDrawnP10P90M: [r3(quantile(ground, 0.1)), r3(quantile(ground, 0.9))],
      groundWithin30cm: r3(within),
      buildings,
      buildingPointsInsideOutlines: r3(inside / total),
      registrationShiftM: [joint.dx, joint.dy],
      task580ShiftM: registered[area.name] ?? null,
    };
    console.info(JSON.stringify(row));
    return row;
  });
  const detail = levels(city, tileCloud(parts, city.geo!.origin, []), (x, y) =>
    terrain.groundAt(x, y),
  );
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'place.json'), JSON.stringify({ projectFile, report, detail }, null, 1));
}

/** The level of detail at the default budget from look.ts's cameras over Fall Creek and over the
 * whole survey, as `LidarPoints.update` reckons it: the share of each tile in view drawn, by its
 * distance from the eye in 100 m bands, and the farthest tile drawn whole against the nearest
 * thinned. The canvas as the bench's: 1280 by 750 pixels. */
function levels(
  city: ReturnType<typeof readProject>['city'],
  cloud: LidarCloud,
  groundAt: (x: number, y: number) => number,
) {
  const ring = boxRing(city, readAreas().find((a) => a.name === 'fallcreek')!.box).slice(0, -1);
  const fallcreek = {
    x: ring.reduce((s, p) => s + p.x, 0) / 4,
    y: ring.reduce((s, p) => s + p.y, 0) / 4,
  };
  const xs = cloud.tiles.map((t) => t.minX),
    ys = cloud.tiles.map((t) => t.minY);
  const survey = {
    x: (Math.min(...xs) + Math.max(...xs) + cloud.tileM) / 2,
    y: (Math.min(...ys) + Math.max(...ys) + cloud.tileM) / 2,
  };
  const boxes = cloud.tiles.map(
    (t) =>
      new Box3(
        new Vector3(t.minX, t.zMin, t.minY),
        new Vector3(t.minX + cloud.tileM, t.zMax, t.minY + cloud.tileM),
      ),
  );
  const GROUPS = lidarClassKeys.length;
  return (
    [
      ['fallcreek overview', fallcreek, cameras.overview],
      ['fallcreek close', fallcreek, cameras.close],
      ['survey', survey, [0.9, 50, 20]],
    ] as const
  ).map(([label, centre, [zoom, pitch, bearing]]) => {
    const camera = new PerspectiveCamera(45, 1280 / 750);
    const distance = 750 / (2 * Math.tan((45 * Math.PI) / 360) * zoom);
    const ground = groundAt(centre.x, centre.y);
    const a = (pitch * Math.PI) / 180,
      b = (bearing * Math.PI) / 180;
    camera.position.set(
      centre.x + distance * Math.cos(a) * Math.sin(b),
      ground + distance * Math.sin(a),
      centre.y + distance * Math.cos(a) * Math.cos(b),
    );
    camera.near = Math.max(0.2, distance / 10);
    camera.far = Math.max(5000, distance * 10);
    camera.lookAt(centre.x, ground, centre.y);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const frustum = new Frustum().setFromProjectionMatrix(
      new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    const closest = new Vector3();
    const d2 = Float64Array.from(boxes, (box) =>
      frustum.intersectsBox(box)
        ? Math.max(1, box.clampPoint(camera.position, closest).distanceToSquared(camera.position))
        : Infinity,
    );
    const counts = new Uint32Array(cloud.tiles.length * GROUPS);
    const shown = lidarClassKeys.map(() => true);
    const drawn = lidarDetail(cloud.tiles, d2, shown, 2_000_000, counts);
    const bands = new Map<number, { inView: number; drawn: number }>();
    let wholeFar = 0,
      thinnedNear = Infinity;
    cloud.tiles.forEach((tile, t) => {
      if (!Number.isFinite(d2[t]!)) return;
      const n = tile.runs[GROUPS]! - tile.runs[0]!;
      let m = 0;
      for (let g = 0; g < GROUPS; g++) m += counts[t * GROUPS + g]!;
      const d = Math.sqrt(d2[t]!);
      const band = Math.floor(d / 100) * 100;
      const entry = bands.get(band) ?? { inView: 0, drawn: 0 };
      entry.inView += n;
      entry.drawn += m;
      bands.set(band, entry);
      if (m >= n - GROUPS) wholeFar = Math.max(wholeFar, d);
      else thinnedNear = Math.min(thinnedNear, d);
    });
    const row = {
      view: label,
      cameraDistanceM: Math.round(distance),
      drawn,
      inView: [...bands.values()].reduce((s, v) => s + v.inView, 0),
      wholeTilesUpToM: Math.round(wholeFar),
      thinnedFromM: Number.isFinite(thinnedNear) ? Math.round(thinnedNear) : null,
      byDistance: [...bands]
        .sort((p, q) => p[0] - q[0])
        .map(([band, v]) => ({
          fromM: band,
          inView: v.inView,
          drawn: v.drawn,
          share: r3(v.drawn / v.inView),
        })),
    };
    console.info(JSON.stringify(row));
    return row;
  });
}

// zoom (pixels a metre), pitch, bearing: bench/lidar/look.ts's.
const cameras = { overview: [3.4, 50, 20], close: [9, 55, 20] } as const;

async function look() {
  const { city } = readProject(projectFile);
  const centres = Object.fromEntries(
    readAreas().map((area) => {
      const ring = boxRing(city, area.box).slice(0, -1);
      return [
        area.name,
        {
          x: ring.reduce((s, p) => s + p.x, 0) / ring.length,
          y: ring.reduce((s, p) => s + p.y, 0) / ring.length,
        },
      ];
    }),
  );
  mkdirSync(out, { recursive: true });
  const server = spawn(
    process.execPath,
    [
      resolve('node_modules/vite/bin/vite.js'),
      '--mode',
      'test',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--strictPort',
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  const browser = await chromium.launch({
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
  });
  const result: Record<string, unknown> = { projectFile };
  try {
    const url = `http://127.0.0.1:${port}/`;
    for (let tries = 0; ; tries++) {
      if (
        await fetch(url).then(
          (r) => r.ok,
          () => false,
        )
      )
        break;
      if (tries > 240) throw new Error('dev server did not start');
      await new Promise((done) => setTimeout(done, 500));
    }
    const fresh = async () => {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        reducedMotion: 'reduce',
        storageState: {
          cookies: [],
          origins: [
            {
              origin: new URL(url).origin,
              // Model city, High, the crowns in full (owner: autumn foliage for every screenshot);
              // the visual settings' stored version is lighting-store's visualVersion.
              localStorage: [
                { name: 'cityflows.quality', value: 'high' },
                {
                  name: 'cityflows.visual',
                  value: JSON.stringify({ ...firstVisual, foliageSeason: 'autumn', version: 2 }),
                },
              ],
            },
          ],
        },
      });
      page.setDefaultTimeout(300_000);
      await page.route(/^https:\/\//, (route) => route.abort());
      await page.goto(`${url}?city=grid5x5&debug`);
      await page.waitForFunction(() => {
        try {
          return !!window.cityflows?.city?.();
        } catch {
          return false;
        }
      });
      const t0 = Date.now();
      await page.getByLabel('Open project').setInputFiles(projectFile);
      await page.waitForFunction(() => {
        try {
          return (window.cityflows?.city?.()?.terrain?.insets?.length ?? 0) > 0;
        } catch {
          return false;
        }
      });
      await page.getByRole('button', { name: 'Play', exact: true }).isEnabled();
      console.info(`project open ${Date.now() - t0} ms`);
      await page.waitForTimeout(2000);
      await page.getByRole('button', { name: '3D', exact: true }).click();
      await page.waitForFunction(() => !!window.cityflows?.view3D?.());
      return page;
    };
    const page = await fresh();
    result.gpu = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const debug = gl?.getExtension('WEBGL_debug_renderer_info');
      return debug ? String(gl!.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : 'unavailable';
    });
    const view = page.getByLabel('3D city view', { exact: true });
    const hashes = async () => ({
      simulation: await page.evaluate(() => window.cityflows!.hash()),
      city: createHash('sha256')
        .update(await page.evaluate(() => JSON.stringify(window.cityflows!.city!())))
        .digest('hex'),
    });
    const off = await hashes();
    result.foliageSeason = await page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('cityflows.visual') ?? '{}') as { foliageSeason?: string })
          .foliageSeason,
    );
    console.info(`foliage season ${result.foliageSeason}`);
    const framesOf = async () => Number(await view.getAttribute('data-frames'));
    const settle = async () => {
      for (let last = -1, now = await framesOf(); now !== last; now = await framesOf()) {
        last = now;
        await page.waitForTimeout(2500);
      }
    };

    const develop = page.getByRole('navigation', { name: 'Panels' }).getByRole('button', {
      name: 'Develop',
      exact: true,
    });
    const debug = page.getByRole('region', { name: 'Debug views' });
    const panel = async (open: boolean) => {
      if ((await develop.getAttribute('aria-pressed')) !== String(open)) await develop.click();
      if (open && !(await debug.isVisible()))
        await page.getByRole('button', { name: 'Debug', exact: true }).click();
    };
    // The city's 3D build first (it goes on in steps after the view opens), then the files: the
    // time to read, place and tile them (the readout), and to the first frame that draws them.
    await page.locator('section[aria-label^="Opening "]').waitFor({ state: 'detached' });
    await settle();
    await panel(true);
    const t0 = Date.now();
    await debug.getByLabel('LiDAR files').setInputFiles(names.map((n) => `${data}/${n}.las`));
    await debug.getByText(/points in 5 files/).waitFor();
    result.openMs = Date.now() - t0;
    await page.waitForFunction(
      () =>
        !!document.querySelector('[aria-label="3D city view"]')?.getAttribute('data-debug-lidar'),
    );
    result.drawnMs = Date.now() - t0;
    console.info(`five files read ${result.openMs} ms, drawn ${result.drawnMs} ms`);
    result.loaded = JSON.parse((await view.getAttribute('data-debug-lidar'))!);

    const lidar = async () =>
      JSON.parse((await view.getAttribute('data-debug-lidar')) ?? 'null') as {
        drawn: number;
      } | null;
    const set = async (fields: {
      shown?: boolean;
      budget?: string;
      size?: string;
      colour?: string;
      classes?: Record<string, boolean>;
    }) => {
      await panel(true);
      if (fields.shown !== undefined)
        await debug
          .getByRole('checkbox', { name: 'LiDAR points', exact: true })
          .setChecked(fields.shown);
      if (fields.budget)
        await debug.getByLabel('Point budget').selectOption({ label: fields.budget });
      if (fields.size) await debug.getByLabel('Point size').selectOption({ label: fields.size });
      if (fields.colour)
        await debug.getByLabel('Point colour').selectOption({ label: fields.colour });
      for (const [name, on] of Object.entries(fields.classes ?? {}))
        await debug.getByRole('checkbox', { name, exact: true }).setChecked(on);
      await panel(false);
    };
    const setView = async (centre: Vec2, camera: readonly number[]) => {
      const [zoom, pitch, bearing] = camera;
      await page.evaluate(([c, z, p, b]) => window.cityflows!.setView3D!(c, z, p, b), [
        centre,
        zoom,
        pitch,
        bearing,
      ] as const);
      await settle();
    };
    const timing = () =>
      page.evaluate(async () => {
        const canvas = document.querySelector('[aria-label="3D city view"]') as HTMLElement;
        const gpu = () =>
          JSON.parse(canvas.dataset.gpuTime ?? '{"totalMs":0,"frames":0}') as {
            totalMs: number;
            frames: number;
          };
        window.cityflowsRenderContinuously = true;
        const frames: number[] = [],
          renders: number[] = [];
        let capturing = false;
        const observer = new PerformanceObserver((list) => {
          if (capturing)
            for (const entry of list.getEntries())
              if (entry.name === 'cityflows:render3d') renders.push(entry.duration);
        });
        observer.observe({ entryTypes: ['measure'] });
        let last = 0,
          g0 = gpu();
        for (let i = 0; i < 210; i++) {
          const now = await new Promise<number>((done) => requestAnimationFrame(done));
          if (i === 30) g0 = gpu();
          capturing = i >= 30;
          if (capturing && last) frames.push(now - last);
          last = now;
        }
        observer.disconnect();
        window.cityflowsRenderContinuously = false;
        const g1 = gpu();
        const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
        const sorted = frames.toSorted((a, b) => a - b);
        return {
          frameMs: +mean(frames).toFixed(2),
          frameP90Ms: +sorted[Math.floor(0.9 * (sorted.length - 1))]!.toFixed(2),
          renderMs: +mean(renders).toFixed(2),
          gpuMs: +((g1.totalMs - g0.totalMs) / Math.max(1, g1.frames - g0.frames)).toFixed(2),
        };
      });
    const shot = async (name: string) => {
      const [, png] = await page.evaluate(() => window.cityflows!.capture3D!());
      writeFileSync(join(out, `${name}.png`), Buffer.from(png!.split(',')[1]!, 'base64'));
    };

    // Frame times and points drawn at the default budget, view on and off, every area and camera.
    const rows: Record<string, unknown>[] = [];
    for (const shown of [true, false]) {
      await set({ shown });
      for (const name of names)
        for (const [label, camera] of Object.entries(cameras)) {
          await setView(centres[name]!, camera);
          const t = await timing();
          const row = { shown, area: name, view: label, drawn: (await lidar())?.drawn ?? 0, ...t };
          console.info(JSON.stringify(row));
          rows.push(row);
        }
    }
    result.frames = rows;
    await set({ shown: true });
    // The whole survey from above, and the budget sweep there and at Fall Creek.
    const middle = {
      x: names.reduce((s, n) => s + centres[n]!.x, 0) / names.length,
      y: names.reduce((s, n) => s + centres[n]!.y, 0) / names.length,
    };
    const sweep: Record<string, unknown>[] = [];
    for (const [label, centre, camera] of [
      ['survey', middle, [0.9, 50, 20]],
      ['fallcreek overview', centres.fallcreek!, cameras.overview],
      ['fallcreek close', centres.fallcreek!, cameras.close],
    ] as const) {
      for (const budget of [
        '8,000,000',
        '4,000,000',
        '2,000,000',
        '1,000,000',
        '500,000',
        '250,000',
      ]) {
        await set({ budget });
        await setView(centre, camera);
        const row = {
          view: label,
          budget,
          drawn: (await lidar())?.drawn ?? 0,
          ...(await timing()),
        };
        console.info(JSON.stringify(row));
        sweep.push(row);
      }
    }
    result.sweep = sweep;
    await set({ budget: '2,000,000' });

    // Screenshots (Model city, High, autumn foliage), each with the view off beside it. The survey classes only ground (2), noise (7, 18) and bridge
    // decks (17): roofs and crowns are all its unclassified points (1), shown alone.
    const shots = [
      ['1-fallcreek-close-class', centres.fallcreek!, [14, 55, 20], {}],
      [
        '2-fallcreek-roofs-unclassified-height',
        centres.fallcreek!,
        [22, 60, 200],
        { classes: { Ground: false, Other: false }, colour: 'Height above ground' },
      ],
      [
        '3-cascadilla-trees-unclassified-return',
        centres.cascadilla!,
        [12, 50, 20],
        { classes: { Ground: false, Other: false }, colour: 'Return' },
      ],
      ['4-overview-default-budget', middle, [0.9, 50, 20], {}],
    ] as const;
    for (const [name, centre, camera, fields] of shots) {
      await set({
        shown: true,
        classes: { Ground: true, Other: true },
        colour: 'Class',
        ...fields,
      });
      await setView(centre, camera);
      await shot(name);
      await set({ shown: false });
      await setView(centre, camera);
      await shot(`${name}-view-off`);
    }
    await set({ shown: true, classes: { Ground: true, Other: true }, colour: 'Class' });

    // Hashes: the view on, then off, against before it was opened; then the simulation run on.
    const on = await hashes();
    await set({ shown: false });
    const offAgain = await hashes();
    await page.evaluate(() => window.cityflows!.step(60));
    const steppedWithView = await page.evaluate(() => window.cityflows!.hash());
    await page.close();
    const plain = await fresh();
    await plain.evaluate(() => window.cityflows!.step(60));
    const steppedWithout = await plain.evaluate(() => window.cityflows!.hash());
    await plain.close();
    result.hashes = { off, on, offAgain, steppedWithView, steppedWithout };
    console.info(JSON.stringify(result.hashes));
  } finally {
    writeFileSync(join(out, 'look.json'), JSON.stringify(result, null, 1));
    await browser.close();
    server.kill();
  }
}

if (process.argv[2] === 'place') place();
else if (process.argv[2] === 'look') await look();
else throw new Error('bench/lidar/view.ts place | look');
