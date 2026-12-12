import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { chromium, type Page } from '@playwright/test';
import { lonLatToLocal } from '../src/geo/projection';
import type { Vec2 } from '../src/geo/vec2';
import type { Project } from '../src/project/types';
import { compile, openingDetail } from '../src/network';
import {
  openBundled,
  projectFile,
  readArchive,
  realPlaceBuilds,
  shardDir,
  shardedPlaces,
} from './bundled-cities';
import { probeMorning } from './import-probe';
import { bundledRegionFocus, bundledRegionWindows, windowFor } from '../src/project/windows';

// TASK-523: the region harness. For each place: the import (with --import: the builder in a child
// process, no cache, its time and peak memory), the archive's size, the load in the browser (first
// 2D frame, ready, first 3D frame, JS heap, the 3D scene's geometry bytes), the frame cost along
// five camera paths, and the simulation's speed headless. The paths are given in longitude and
// latitude, so every place frames the same ground (a small place shows its own ground, or none):
//   overview        the whole 22 km square from high (camera 30 km out, pitch 55)
//   mid             the city from 3 km (pitch 45)
//   street-oldtown  the Altstadt from 150 m (pitch 35)
//   airport         EDHL's Apron 1 from 400 m (pitch 40)
//   flyover         a 20 s pan from the square's south-west corner to its north-east one, 1.5 km
//                   out at pitch 45
// Chromium runs on the GPU (ANGLE on Direct3D 11) without vsync or a frame cap, so the interval
// between animation frames is the frame's whole cost; the GPU time is the view's timer query
// (`data-gpu-time`). The sim is paused while frames are sampled. `simSpeed` is simulated seconds per
// wall second from 07:00 to --sim-until (default 09:00) at the place's own demand (its scenario's
// persons per resident, mode choice on), headless, one core; `simStepMsMedian` the median step's
// wall time. --browser-sim <hour> runs the sim in the page instead, as the app runs it (its worker,
// the bundled population, the view drawing): stepped as fast as it goes from the start to <hour>
// (the speed of each 5 sim minutes), then played for --browser-sim-s wall seconds (default 120) at
// x1 and at the fastest speed in 2D, then at both in 3D: whether the clock keeps up. --no-frames
// skips the load and camera paths.
// Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/region-perf.ts <out-dir>
//     --place <id>[,<id>...] [--rounds N] [--frames N] [--import] [--no-browser] [--no-sim]
//     [--sim-until 9] [--url http://localhost:5199/] [--window full|<window id>] [--shots <dir>]
//     [--headed] [--browser-sim <hour> [--browser-sim-s 120]] [--no-frames]
// --shots saves a screenshot of each camera path (the flyover's at its end) to <dir>.
// Without --url it builds the app in test mode and serves it on port 5199.

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};

/** The square of Lübeck and surroundings (TASK-523), and the places the paths look at. */
const square = { west: 10.532417, south: 53.769186, east: 10.867583, north: 53.966814 };
const oldTown = { lon: 10.6855, lat: 53.8665 };
const apron = { lon: 10.70234, lat: 53.80442 };

/** A camera: its target, distance (m), pitch and bearing (degrees). */
interface Shot {
  centre: Vec2;
  distanceM: number;
  pitch: number;
  bearing: number;
}

async function childImport(id: string) {
  const start = performance.now();
  const json = await realPlaceBuilds[id]!();
  const importS = (performance.now() - start) / 1000;
  console.log(
    JSON.stringify({
      importS,
      importPeakGB: process.resourceUsage().maxRSS / 1e6,
      cityMB: json.length / 1e6,
    }),
  );
}

function measureImport(id: string) {
  const child = spawnSync(
    process.execPath,
    [
      '--max-old-space-size=28000',
      '--experimental-strip-types',
      '--import',
      './bench/register.ts',
      'bench/region-perf.ts',
      '--child-import',
      id,
    ],
    { env: { ...process.env, CITYFLOWS_NO_CACHE: '1' }, encoding: 'utf8', maxBuffer: 1 << 26 },
  );
  if (child.status !== 0) throw new Error(`${id} import failed: ${child.stderr.slice(-2000)}`);
  return JSON.parse(child.stdout.trim().split('\n').at(-1)!) as Record<string, number>;
}

/** The archive's bytes as committed and served: a sharded place's gzipped core and tiles. */
function archiveBytes(id: string): number {
  if (!shardedPlaces.has(id)) return statSync(projectFile(id)).size;
  const dir = shardDir(id);
  const walk = (path: string): number =>
    statSync(path).isDirectory()
      ? readdirSync(path).reduce((sum, name) => sum + walk(join(path, name)), 0)
      : statSync(path).size;
  return walk(dir);
}

function measureSim(id: string, untilH: number) {
  return openBundled(id).then(({ city, scenarios }) => {
    // As the app compiles it: a large place's walk graph on the cells round its middle (TASK-523).
    const detail = openingDetail(Object.values(city.nodes).map(({ pos }) => pos));
    const result = compile(city, undefined, detail && { detail });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
    // The place's own sample (TASK-523: the region's is calibrated to its real residents).
    const personsPerResident = scenarios[0]?.demand.personsPerResident ?? 0.15;
    const steps: number[] = [];
    let last = 0,
      first = 0,
      simStart = 0,
      simEnd = 0;
    const morning = probeMorning(city, result.compiled, personsPerResident, {
      untilS: untilH * 3600,
      observe(engine) {
        const now = performance.now();
        const timeS = engine.timeS;
        if (!first) [first, simStart] = [now, timeS];
        else steps.push(now - last);
        last = now;
        simEnd = timeS;
      },
    });
    steps.sort((a, b) => a - b);
    return {
      simSpeed: (simEnd - simStart) / ((last - first) / 1000),
      simStepMsMedian: steps[Math.floor(steps.length / 2)] ?? NaN,
      simStepMsP95: steps[Math.floor(steps.length * 0.95)] ?? NaN,
      simUntilH: untilH,
      personsPerResident,
      persons: morning.persons,
      completed: morning.completed,
      failed: morning.failed,
    };
  });
}

const median = (values: number[]) =>
  values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]! : NaN;
const p95 = (values: number[]) =>
  values.length
    ? [...values].sort((a, b) => a - b)[
        Math.min(values.length - 1, Math.floor(values.length * 0.95))
      ]!
    : NaN;

/** Frame intervals and GPU times while the 3D view draws every frame; `move` places the camera
 * before each frame (the flyover). */
async function sampleFrames(page: Page, frames: number, warm: number, move?: Shot[]) {
  return page.evaluate(
    async ({ frames, warm, move }) => {
      const api = window.cityflows!;
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')!;
      const gpu = () =>
        JSON.parse(canvas.dataset.gpuTime ?? '{"totalMs":0,"frames":0}') as {
          totalMs: number;
          frames: number;
        };
      const zoomOf = (distanceM: number) =>
        canvas.clientHeight / (2 * Math.tan((45 * Math.PI) / 360) * distanceM);
      window.cityflowsRenderContinuously = true;
      const intervals: number[] = [],
        gpus: number[] = [];
      // Each refocus that swaps in during the sample (scene.ts `followFocus`).
      const refocuses: { workMs: number; wallMs: number; sliceMs: number }[] = [];
      let seen = canvas.dataset.refocus;
      let last = 0;
      const total = move ? move.length : frames + warm;
      for (let i = 0; i < total; i++) {
        const shot = move?.[i];
        if (shot) api.setView3D!(shot.centre, zoomOf(shot.distanceM), shot.pitch, shot.bearing);
        const before = gpu();
        const now = await new Promise<number>((r) => requestAnimationFrame(r));
        const after = gpu();
        if (canvas.dataset.refocus !== seen) {
          seen = canvas.dataset.refocus;
          if (seen) refocuses.push(JSON.parse(seen));
        }
        if (i >= (move ? 1 : warm)) {
          intervals.push(now - last);
          if (after.frames > before.frames)
            gpus.push((after.totalMs - before.totalMs) / (after.frames - before.frames));
        }
        last = now;
      }
      window.cityflowsRenderContinuously = false;
      return { intervals, gpus, refocuses };
    },
    { frames, warm, move },
  );
}

async function setShot(page: Page, shot: Shot) {
  await page.evaluate((shot) => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')!;
    const zoom = canvas.clientHeight / (2 * Math.tan((45 * Math.PI) / 360) * shot.distanceM);
    window.cityflows!.setView3D!(shot.centre, zoom, shot.pitch, shot.bearing);
  }, shot);
  // Let whatever the view asks for arrive (tiles, chunks) before sampling.
  await page.waitForTimeout(3000);
}

async function measureBrowser(
  page: Page,
  url: string,
  id: string,
  frames: number,
  rounds: number,
  opening?: string,
  shotDir?: string,
) {
  // A region served as windows (plan Task 5a) opens the window nearest its focus (or the one
  // `--window` names; `full` is the whole square): its frame.
  const opens = opening
    ? opening === 'full'
      ? id
      : opening
    : bundledRegionWindows[id]
      ? windowFor(bundledRegionWindows[id], bundledRegionFocus[id]!, (w) =>
          existsSync(`fixtures/projects/${w}/core.cityflows.json.gz`),
        )!.id
      : id;
  // Only the geo reference is needed: read from the core document, not by opening the place
  // (the full square's shards took minutes in node before the page was even asked for).
  const geo = (JSON.parse((await readArchive(opens)).core) as { city: Project['city'] }).city.geo!;
  // Peak JS heap, sampled every second while the page answers: the main thread's (CDP) and the
  // tab's (`performance.memory`, which counts the workers too: the isolates of a renderer share
  // one pointer cage of about 4 GB, the ceiling a stock tab dies at).
  const cdp = await page.context().newCDPSession(page);
  let peakHeapMB = 0;
  let peakTabHeapMB = 0;
  const poll = setInterval(() => {
    cdp
      .send('Runtime.getHeapUsage')
      .then(({ usedSize }) => (peakHeapMB = Math.max(peakHeapMB, usedSize / 1e6)))
      .catch(() => {});
    cdp
      .send('Runtime.evaluate', {
        expression: 'performance.memory.usedJSHeapSize',
        returnByValue: true,
      })
      .then(({ result }) => (peakTabHeapMB = Math.max(peakTabHeapMB, Number(result.value) / 1e6)))
      .catch(() => {});
  }, 1000);
  const local = (p: { lon: number; lat: number }) => lonLatToLocal(geo, p);
  const sw = local({ lon: square.west, lat: square.south }),
    ne = local({ lon: square.east, lat: square.north }),
    centre = local({
      lon: (square.west + square.east) / 2,
      lat: (square.south + square.north) / 2,
    });
  const shots: Record<string, Shot> = {
    overview: { centre, distanceM: 30000, pitch: 55, bearing: 0 },
    mid: { centre: local(oldTown), distanceM: 3000, pitch: 45, bearing: 20 },
    'street-oldtown': { centre: local(oldTown), distanceM: 150, pitch: 35, bearing: 200 },
    airport: { centre: local(apron), distanceM: 400, pitch: 40, bearing: 30 },
  };
  const flyover: Shot[] = [];
  // 20 s at 60 frames a second: 1,200 camera positions, one a frame.
  for (let i = 0; i < 1200; i++) {
    const t = i / 1199;
    flyover.push({
      centre: { x: sw.x + (ne.x - sw.x) * t, y: sw.y + (ne.y - sw.y) * t },
      distanceM: 1500,
      pitch: 45,
      bearing: 45,
    });
  }

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const address = new URL(url);
  address.searchParams.set('city', id);
  if (opening) address.searchParams.set('window', opening);
  await page.goto(address.href, { waitUntil: 'domcontentloaded', timeout: 900_000 });
  const load = await (
    await page.waitForFunction(
      () => {
        const first = performance.getEntriesByName('cityflows:first-frame')[0];
        const play = document.querySelector<HTMLButtonElement>('button[aria-label="Play"]');
        if (!first || !play || play.disabled) return null;
        return { firstFrameMs: first.startTime, readyMs: performance.now() };
      },
      null,
      { timeout: 900_000, polling: 250 },
    )
  ).jsonValue();
  const heap = () =>
    page.evaluate(
      () =>
        ((performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? NaN) /
        1e6,
    );
  const heapReadyMB = await heap();
  for (const name of ['Hide sidebar', 'Hide inspector']) {
    const button = page.getByRole('button', { name, exact: true });
    if (await button.isVisible()) await button.click();
  }
  // 2D at its first framing (the whole place).
  const twoD = await page.evaluate(async (frames) => {
    window.cityflowsRenderContinuously = true;
    const durations: number[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const e of list.getEntries())
        if (e.name === 'cityflows:render') durations.push(e.duration);
    });
    observer.observe({ entryTypes: ['measure'] });
    const intervals: number[] = [];
    let last = 0;
    for (let i = 0; i < frames + 30; i++) {
      const now = await new Promise<number>((r) => requestAnimationFrame(r));
      if (i >= 30) intervals.push(now - last);
      last = now;
    }
    observer.disconnect();
    window.cityflowsRenderContinuously = false;
    return { intervals, durations };
  }, frames);
  const click = await page.evaluate(() => performance.now());
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await page.waitForFunction(
    () => performance.getEntriesByName('cityflows:first-frame-3d').length > 0,
    null,
    { timeout: 900_000, polling: 250 },
  );
  const firstFrame3dMs =
    (await page.evaluate(
      () => performance.getEntriesByName('cityflows:first-frame-3d')[0]!.startTime,
    )) - click;
  const buildMs = Number(
    await page.locator('canvas[data-view="3d"]').getAttribute('data-build-ms'),
  );
  await page.mouse.move(0, 400);
  // Where the 3D view is built round, and the walk detail's moves so far (TASK-523).
  const where = () =>
    page.evaluate(() => ({
      focus: document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')?.dataset.focus,
      refocus: document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')?.dataset.refocus,
      refocusSteps:
        document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')?.dataset.refocusSteps,
      afterSwapMs:
        document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')?.dataset.afterSwapMs,
      // Each move clears the one before: the last one's start and length.
      lastDetailMove: performance
        .getEntriesByName('cityflows:detail-move')
        .map((e) => [Math.round(e.startTime), Math.round(e.duration)]),
    }));
  console.info(
    id,
    '3d',
    `tab heap ${Math.round(await heap())} MB`,
    await where(),
    new Date().toISOString(),
  );
  const paths: Record<string, Record<string, number>> = {};
  const samples: Record<string, { intervals: number[]; gpus: number[] }> = {};
  const flyoverRefocuses: { workMs: number; wallMs: number; sliceMs: number }[] = [];
  for (let round = 0; round < rounds; round++) {
    for (const [name, shot] of Object.entries(shots)) {
      await setShot(page, shot);
      const s = await sampleFrames(page, frames, 30);
      (samples[name] ??= { intervals: [], gpus: [] }).intervals.push(...s.intervals);
      samples[name]!.gpus.push(...s.gpus);
      if (shotDir && round === 0)
        await page.screenshot({ path: join(shotDir, `${id}-${name}.png`) });
      console.info(
        id,
        name,
        `tab heap ${Math.round(await heap())} MB`,
        await where(),
        new Date().toISOString(),
      );
    }
    await setShot(page, flyover[0]!);
    const s = await sampleFrames(page, 0, 0, flyover);
    if (shotDir && round === 0)
      await page.screenshot({ path: join(shotDir, `${id}-flyover-end.png`) });
    (samples.flyover ??= { intervals: [], gpus: [] }).intervals.push(...s.intervals);
    samples.flyover!.gpus.push(...s.gpus);
    flyoverRefocuses.push(...s.refocuses);
  }
  for (const [name, s] of Object.entries(samples))
    paths[name] = {
      frameMsMedian: median(s.intervals),
      frameMsP95: p95(s.intervals),
      gpuMsMedian: median(s.gpus),
      longestFrameMs: Math.max(...s.intervals),
      frames: s.intervals.length,
      // The flyover crosses the square at 1.5 km/s: the focus is rebuilt in slices all the way.
      ...(name === 'flyover'
        ? {
            refocuses: flyoverRefocuses.length,
            refocusWorkMs: Math.round(flyoverRefocuses.reduce((sum, r) => sum + r.workMs, 0)),
            refocusSliceMsMax: Math.max(0, ...flyoverRefocuses.map((r) => r.sliceMs)),
          }
        : {}),
    };
  // The scene's geometry after every path was drawn.
  const memory = await page.evaluate(() => window.cityflows!.memory3D?.() ?? null);
  const renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2')!;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown';
  });
  clearInterval(poll);
  return {
    opens,
    peakHeapMB,
    peakTabHeapMB,
    loadToFirstFrameS: load.firstFrameMs / 1000,
    loadToReadyS: load.readyMs / 1000,
    // TASK-523: the load's stages (src/ui/store.ts), in seconds.
    loadStagesS: await page.evaluate(() =>
      Object.fromEntries(
        performance
          .getEntriesByType('measure')
          .filter((e) => e.name.startsWith('cityflows:load-'))
          .map((e) => [e.name.slice('cityflows:load-'.length), +(e.duration / 1000).toFixed(1)]),
      ),
    ),
    firstFrame3dS: firstFrame3dMs / 1000,
    build3dS: buildMs / 1000,
    heapMB: { ready: heapReadyMB, after3d: await heap() },
    gpuMB: memory?.geometryMB ?? null,
    memory3d: memory,
    '2d-overview': {
      frameMsMedian: median(twoD.intervals),
      frameMsP95: p95(twoD.intervals),
      renderMsMedian: median(twoD.durations),
      longestFrameMs: Math.max(...twoD.intervals),
    },
    paths,
    renderer,
    errors,
  };
}

/** TASK-523: the sim's speed in the page (its worker), stepped flat out to `untilH`, then played. */
async function measureBrowserSim(
  page: Page,
  url: string,
  id: string,
  untilH: number,
  playS: number,
  opening?: string,
) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const address = new URL(url);
  address.searchParams.set('city', id);
  if (opening) address.searchParams.set('window', opening);
  await page.goto(address.href, { waitUntil: 'domcontentloaded', timeout: 900_000 });
  await page.waitForFunction(
    () => {
      const play = document.querySelector<HTMLButtonElement>('button[aria-label="Play"]');
      return play && !play.disabled;
    },
    null,
    { timeout: 900_000, polling: 250 },
  );
  for (const name of ['Hide sidebar', 'Hide inspector']) {
    const button = page.getByRole('button', { name, exact: true });
    if (await button.isVisible()) await button.click();
  }
  const metrics = () =>
    page.evaluate(async () => {
      const { timeS, trips } = await window.cityflows!.metrics();
      return { timeS, trips };
    });
  const tabHeapMB = () =>
    page.evaluate(
      () =>
        ((performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? NaN) /
        1e6,
    );
  const step = (steps: number) => page.evaluate((n) => window.cityflows!.step(n), steps);
  const before = await metrics();
  await step(1);
  const dtS = (await metrics()).timeS - before.timeS;
  // Flat out: 5 sim minutes a call, each call's wall time.
  const stepped: { untilH: number; speed: number; driving: number; queuedOrigin: number }[] = [];
  for (;;) {
    const { timeS } = await metrics();
    const left = Math.round((untilH * 3600 - timeS) / dtS);
    if (left <= 0) break;
    const steps = Math.min(left, Math.round(300 / dtS));
    const start = performance.now();
    await step(steps);
    const wallS = (performance.now() - start) / 1000;
    const now = await metrics();
    stepped.push({
      untilH: +(now.timeS / 3600).toFixed(3),
      speed: +((steps * dtS) / wallS).toFixed(2),
      driving: now.trips.driving,
      queuedOrigin: now.trips.queuedOrigin,
    });
    console.info(id, 'browser-sim step', JSON.stringify(stepped.at(-1)));
  }
  // Played as the app plays: the clock against the wall, over `playS` seconds.
  const play = async (label: string) => {
    const start = await metrics();
    const startMs = performance.now();
    await page.waitForTimeout(playS * 1000);
    const end = await metrics();
    const result = {
      speed: +((end.timeS - start.timeS) / ((performance.now() - startMs) / 1000)).toFixed(2),
      fromH: +(start.timeS / 3600).toFixed(3),
      toH: +(end.timeS / 3600).toFixed(3),
      driving: end.trips.driving,
      tabHeapMB: Math.round(await tabHeapMB()),
    };
    console.info(id, 'browser-sim', label, JSON.stringify(result));
    return result;
  };
  const speeds = await page
    .locator('label.ov-speed select option')
    .evaluateAll((options) => options.map((o) => Number((o as HTMLOptionElement).value)));
  const fastest = Math.max(...speeds);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  const x1 = await play('x1 2d');
  await page.locator('label.ov-speed select').first().selectOption(String(fastest));
  const fast2d = await play(`x${fastest} 2d`);
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await page.waitForFunction(
    () => performance.getEntriesByName('cityflows:first-frame-3d').length > 0,
    null,
    { timeout: 900_000, polling: 250 },
  );
  const fast3d = await play(`x${fastest} 3d`);
  await page.locator('label.ov-speed select').first().selectOption('1');
  const x13d = await play('x1 3d');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  return {
    browserSim: {
      dtS,
      stepped,
      played: { x1, [`x${fastest}`]: fast2d, [`x${fastest}3d`]: fast3d, x13d },
    },
    browserSimErrors: errors,
  };
}

async function main() {
  if (args[0] === '--child-import') return childImport(args[1]!);
  const out = resolve(args[0] ?? '');
  if (!args[0] || args[0].startsWith('--'))
    throw new Error('Usage: bench/region-perf.ts <out-dir> --place <id>');
  mkdirSync(out, { recursive: true });
  const places = (option('place') ?? 'luebeck-region').split(',');
  const rounds = Number(option('rounds') ?? 1);
  const frames = Number(option('frames') ?? 180);
  const report: Record<string, unknown> = {
    startedAt: new Date().toISOString(),
    machine: { cpus: (await import('node:os')).cpus().length },
  };

  let server: ReturnType<typeof spawn> | undefined;
  let url = option('url') ?? process.env.CITYFLOWS_SHOTS_URL;
  const browserWanted = !args.includes('--no-browser');
  if (browserWanted && !url) {
    const outDir = resolve('node_modules/.cache/region-perf-build');
    const vite = resolve('node_modules/vite/bin/vite.js');
    const built = spawnSync(
      process.execPath,
      [vite, 'build', '--mode', 'test', '--outDir', outDir],
      {
        stdio: 'inherit',
      },
    );
    if (built.status !== 0) throw new Error('vite build failed');
    server = spawn(
      process.execPath,
      [
        vite,
        'preview',
        '--outDir',
        outDir,
        '--port',
        '5199',
        '--strictPort',
        '--host',
        'localhost',
      ],
      { stdio: 'ignore' },
    );
    url = 'http://localhost:5199/';
    for (let i = 0; i < 120; i++) {
      try {
        if ((await fetch(url)).ok) break;
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
  const browser = browserWanted
    ? await chromium.launch({
        // --headed: a visible window, as the owner's Chrome runs (the acceptance runs are headed).
        headless: !args.includes('--headed'),
        args: [
          '--use-angle=d3d11',
          '--enable-gpu',
          '--ignore-gpu-blocklist',
          '--disable-gpu-vsync',
          '--disable-frame-rate-limit',
          '--enable-precise-memory-info',
        ],
      })
    : undefined;
  try {
    for (const id of places) {
      const entry: Record<string, unknown> = {
        archiveMB: archiveBytes(id) / 1e6,
      };
      report[id] = entry;
      // Each stage is written as it ends, so a later stage's failure keeps the earlier ones.
      const stage = (name: string, values: Record<string, unknown>) => {
        Object.assign(entry, values);
        writeFileSync(join(out, 'region-perf.json'), JSON.stringify(report, null, 2));
        console.info(id, name, JSON.stringify(values));
      };
      if (args.includes('--import')) stage('import', measureImport(id));
      if (browser && !args.includes('--no-frames')) {
        const context = await browser.newContext({
          viewport: { width: 1920, height: 1080 },
          deviceScaleFactor: 1,
          reducedMotion: 'reduce',
          colorScheme: 'light',
        });
        await context.addInitScript(() => localStorage.setItem('cityflows.hints', 'done'));
        const origin = new URL(url!).origin;
        await context.route('**/*', (route) =>
          new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
        );
        const page = await context.newPage();
        page.setDefaultTimeout(900_000);
        // A renderer that runs out of memory ends the page; waiting on it would last the timeout.
        const crashed = new Promise<never>((_, reject) =>
          page.on('crash', () => reject(new Error(`${id}: the page crashed`))),
        );
        try {
          stage(
            'browser',
            await Promise.race([
              measureBrowser(page, url!, id, frames, rounds, option('window'), option('shots')),
              crashed,
            ]),
          );
        } catch (error) {
          stage('browser', { browserError: String(error) });
        }
        await context.close();
      }
      const browserSimH = option('browser-sim');
      if (browser && browserSimH) {
        const context = await browser.newContext({
          viewport: { width: 1920, height: 1080 },
          deviceScaleFactor: 1,
          reducedMotion: 'reduce',
          colorScheme: 'light',
        });
        await context.addInitScript(() => localStorage.setItem('cityflows.hints', 'done'));
        const page = await context.newPage();
        page.setDefaultTimeout(3_600_000);
        const crashed = new Promise<never>((_, reject) =>
          page.on('crash', () => reject(new Error(`${id}: the page crashed`))),
        );
        try {
          stage(
            'browser-sim',
            await Promise.race([
              measureBrowserSim(
                page,
                url!,
                id,
                Number(browserSimH),
                Number(option('browser-sim-s') ?? 120),
                option('window'),
              ),
              crashed,
            ]),
          );
        } catch (error) {
          stage('browser-sim', { browserSimError: String(error) });
        }
        await context.close();
      }
      if (!args.includes('--no-sim'))
        stage('sim', await measureSim(id, Number(option('sim-until') ?? 9)));
    }
  } finally {
    await browser?.close();
    server?.kill();
  }
}

await main();
