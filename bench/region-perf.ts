import { spawn, spawnSync } from 'node:child_process';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';
import { chromium, type Browser, type CDPSession, type Page } from '@playwright/test';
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
//     [--headed] [--channel chrome] [--browser-sim <hour> [--far-field meso] [--browser-sim-s 120] [--browser-sim-speeds 5,20 [--worker-profile <prefix>] [--far-shot <png>] [--readable-build]]] [--no-frames] [--cdp-port N] [--chrome-log <file>] [--trace-gc]
//     [--switch-test <hour> [--switch-speed 0] [--opens 1] [--camera-s 180] [--alloc-profile <prefix>] [--live-profile <prefix>] [--cpu-profile <file>] [--camera-cpu-profile <file>] [--round-trips N] [--back-profile <file>] [--trips-cpu-profile <file>] [--camera-mode continuous] [--pan-out-m <m>] [--return-profile <file>] [--detail-move [--move-cpu-profile <file>] [--move-alloc-profile <file>]] [--low-camera <m>] [--snapshot-2d <file>] [--live-profile-2d <prefix> [--live-profile-moved]] [--collect-before-switch <opens>] [--build-idle-ms <ms>] [--phase2-orbit [--street-trace <file>]]]
// --channel chrome: the installed stock Chrome instead of Playwright's Chromium (the owner's browser,
// whose V8 heap limit is lower: 3760 MB against 4396 MB on this machine), same flags.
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
/** TASK-523: the owner's crash: the switch to 3D with the clock running. A cold open steps flat out
 * to 07:30, plays at `speed` (0: the fastest) to `toH`, switches to 3D while playing, moves the
 * camera, switches back to 2D and again to 3D. A page that stops answering for 60 s has crashed
 * (a V8 out-of-memory fires no crash event). */
/** The run's playback speeds: the speed menu's (TASK-531's run bar), else the old select's. */
async function speedOptions(page: Page): Promise<number[]> {
  const select = page.locator('label.ov-speed select').first();
  if (await select.count())
    return select
      .locator('option')
      .evaluateAll((options) => options.map((o) => Number((o as HTMLOptionElement).value)));
  return page
    .getByRole('group', { name: 'Playback speed', includeHidden: true })
    .getByRole('button', { includeHidden: true })
    .evaluateAll((buttons) => buttons.map((b) => Number(b.textContent!.replace('×', ''))));
}

/** Chooses a playback speed: in the speed menu (opened for it), else the old select. */
async function chooseSpeed(page: Page, speed: number | string) {
  const select = page.locator('label.ov-speed select').first();
  if (await select.count()) return void (await select.selectOption(String(speed)));
  await page
    .getByRole('group', { name: 'Playback speed', includeHidden: true })
    .getByRole('button', { name: `×${speed}`, exact: true, includeHidden: true })
    .evaluate((button) => {
      const menu = button.closest<HTMLElement>('[popover]');
      if (menu && !menu.matches(':popover-open')) menu.showPopover();
      (button as HTMLButtonElement).click();
    });
}

async function measureSwitch(
  page: Page,
  url: string,
  id: string,
  toH: number,
  speed: number,
  profile?: string,
  collect = false,
) {
  // --alloc-profile <prefix>: the main thread's allocations over 20 s, in 2D and in 3D, playing.
  const allocations = async (label: string) => {
    if (!profile) return;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('HeapProfiler.enable');
    await cdp.send('HeapProfiler.startSampling', {
      samplingInterval: 16384,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    const started = performance.now();
    await page.waitForTimeout(20_000);
    const { profile: sampled } = await cdp.send('HeapProfiler.stopSampling');
    const wallS = (performance.now() - started) / 1000;
    writeFileSync(`${profile}-${label}.heapprofile`, JSON.stringify(sampled));
    const self = new Map<string, number>();
    let total = 0;
    type Node = (typeof sampled)['head'];
    const walk = (node: Node) => {
      const { functionName, url: source, lineNumber } = node.callFrame;
      const name = `${functionName || '(anonymous)'} ${source.replace(/^.*\//, '')}:${lineNumber + 1}`;
      total += node.selfSize;
      if (node.selfSize) self.set(name, (self.get(name) ?? 0) + node.selfSize);
      for (const child of node.children) walk(child);
    };
    walk(sampled.head);
    const top = [...self]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([name, bytes]) => `${(bytes / 1e6).toFixed(1)} MB ${name}`);
    console.info(id, `allocations ${label}`, (total / 1e6 / wallS).toFixed(1), 'MB/s');
    for (const line of top) console.info('   ', line);
    await cdp.detach();
  };
  const address = new URL(url);
  address.searchParams.set('city', id);
  const opened = performance.now();
  // The 3D build's parts and the long tasks, logged as they come (a tab that dies still has
  // said where it was).
  const onConsole = (message: { text: () => string }) => {
    const text = message.text();
    if (
      text.startsWith('[3d-build]') ||
      text.startsWith('[3d-step]') ||
      text.startsWith('[3d-programs]') ||
      text.startsWith('[longtask]') ||
      text.startsWith('[phase]') ||
      text.startsWith('[clearance]') ||
      text.startsWith('[raster]')
    )
      console.info(id, new Date().toISOString().slice(11, 23), text);
  };
  page.on('console', onConsole);
  await page.goto(address.href, { waitUntil: 'domcontentloaded', timeout: 900_000 });
  // --live-profile <prefix>: what the main heap holds at the 3D click, by allocation site (a
  // sampling profile from the page's start, keeping only objects still alive at its stop).
  const live = option('live-profile');
  let liveSession: CDPSession | undefined;
  if (live) {
    liveSession = await page.context().newCDPSession(page);
    await liveSession.send('HeapProfiler.enable');
    await liveSession.send('HeapProfiler.startSampling', { samplingInterval: 131072 });
  }
  // --live-profile-2d <prefix>: what the page still holds 10 s into 2D after 3D, by allocation
  // site (a sampling profile from the page's start, objects alive after a full collection at its
  // stop), to <prefix>-page.heapprofile, and the worker's likewise. An isolate has one sampling
  // profile at a time, so it excludes the other heap profiles that span the 3D view.
  const live2d = option('live-profile-2d');
  if (live2d && (live || profile || option('back-profile')))
    throw new Error(
      '--live-profile-2d excludes --live-profile, --alloc-profile and --back-profile',
    );
  let live2dSession: CDPSession | undefined;
  let live2dWorker: ReturnType<typeof workerTarget> | undefined;
  if (live2d) {
    live2dSession = await page.context().newCDPSession(page);
    await live2dSession.send('HeapProfiler.enable');
    await live2dSession.send('HeapProfiler.startSampling', { samplingInterval: 131072 });
    // And the worker's, to <prefix>-worker.heapprofile, from when it starts.
    live2dWorker = workerTarget(page).then(async (worker) => {
      await worker.call('HeapProfiler.enable');
      await worker.call('HeapProfiler.startSampling', { samplingInterval: 131072 });
      return worker;
    });
    live2dWorker.catch(() => {});
  }
  await page.waitForFunction(
    () => {
      const play = document.querySelector<HTMLButtonElement>('button[aria-label="Play"]');
      return play && !play.disabled;
    },
    null,
    { timeout: 900_000, polling: 250 },
  );
  const readyS = Math.round((performance.now() - opened) / 1000);
  for (const name of ['Hide sidebar', 'Hide inspector']) {
    const button = page.getByRole('button', { name, exact: true });
    if (await button.isVisible()) await button.click();
  }
  const answer = <T>(work: Promise<T>, s = 60) =>
    Promise.race([
      work,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`no answer for ${s} s`)), s * 1000),
      ),
    ]);
  const metrics = () =>
    answer(
      page.evaluate(async () => {
        const { timeS, trips } = await window.cityflows!.metrics();
        return { timeS, driving: trips.driving };
      }),
    );
  const heapMB = () =>
    answer(
      page.evaluate(
        () =>
          ((performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? NaN) /
          1e6,
      ),
    );
  // Flat out to 07:30 (or `toH` if earlier).
  const startH = Math.min(7.5, toH);
  for (;;) {
    const { timeS } = await metrics();
    if (timeS >= startH * 3600 - 1) break;
    await page.evaluate(
      (n) => window.cityflows!.step(n),
      Math.min(3000, Math.round(startH * 3600 - timeS) * 10),
    );
  }
  const speeds = await speedOptions(page);
  const chosen = speed || Math.max(...speeds);
  await chooseSpeed(page, chosen);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  while ((await metrics()).timeS < toH * 3600) await page.waitForTimeout(2000);
  await allocations('2d');
  const atSwitch = await metrics();
  const heaps: number[] = [];
  const sample = setInterval(() => {
    heapMB()
      .then((mb) => heaps.push(Math.round(mb)))
      .catch(() => {});
  }, 2000);
  const result: Record<string, unknown> = {
    readyS,
    speed: chosen,
    switchAtH: +(atSwitch.timeS / 3600).toFixed(3),
    drivingAtSwitch: atSwitch.driving,
  };
  try {
    const toggle = page.getByRole('button', { name: '3D', exact: true });
    // --alloc-profile: the build's allocations too, and its largest single blocks, the ones that
    // need a free run of the tab's pointer cage.
    let build: CDPSession | undefined;
    if (profile) {
      build = await page.context().newCDPSession(page);
      await build.send('HeapProfiler.enable');
      await build.send('HeapProfiler.startSampling', {
        samplingInterval: 65536,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      });
    }
    if (liveSession) {
      const { profile: sampled } = await liveSession.send('HeapProfiler.stopSampling');
      writeFileSync(`${live}-2d.heapprofile`, JSON.stringify(sampled));
      liveSites(id, 'live at the click', sampled);
      // And what the build adds and keeps, from the click to the first 3D frame.
      await liveSession.send('HeapProfiler.startSampling', { samplingInterval: 131072 });
    }
    // --cpu-profile <file>: where the build's time goes, from the click to the first 3D frame.
    const cpu = option('cpu-profile');
    let cpuSession: CDPSession | undefined;
    if (cpu) {
      cpuSession = await page.context().newCDPSession(page);
      await cpuSession.send('Profiler.enable');
      await cpuSession.send('Profiler.setSamplingInterval', { interval: 1000 });
      await cpuSession.send('Profiler.start');
    }
    // The build's long tasks (over 50 ms), for the sliced build's longest (TASK-523).
    await page.evaluate(() => {
      const held = window as unknown as { longTasks: number[] };
      held.longTasks = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          held.longTasks.push(entry.duration);
          if (entry.duration > 100)
            console.debug('[longtask]', Math.round(entry.startTime), Math.round(entry.duration));
        }
      }).observe({ type: 'longtask' });
    });
    // The page heap every 250 ms from the click to the first 3D frame, over CDP (served on V8's
    // interrupts, so within long tasks too): its peak is the crash signal.
    const switchHeap = await page.context().newCDPSession(page);
    const clicked = performance.now();
    const switchHeaps: [number, number][] = [];
    // TASK-523 (Phase E): and the heap V8 has committed (`totalSize`), at the same moments.
    const switchCommitted: [number, number][] = [];
    let sampling = false;
    const switchSampler = setInterval(() => {
      if (sampling) return;
      sampling = true;
      const atMs = performance.now() - clicked;
      switchHeap
        .send('Runtime.getHeapUsage')
        .then(({ usedSize, totalSize }) => {
          switchHeaps.push([Math.round(atMs), Math.round(usedSize / 1e6)]);
          switchCommitted.push([Math.round(atMs), Math.round(totalSize / 1e6)]);
        })
        .catch(() => {})
        .finally(() => (sampling = false));
    }, 250);
    // --collect-before-switch: the switch from a freshly collected heap, the case whose build ran
    // to 4 GB before its first full collection (TASK-523).
    if (collect) {
      const gc = await page.context().newCDPSession(page);
      await gc.send('HeapProfiler.collectGarbage');
      const { usedSize } = await gc.send('Runtime.getHeapUsage');
      result.collectedBeforeSwitchMB = Math.round(usedSize / 1e6);
      await gc.detach();
    }
    // TASK-523 (Phase E): the page heap the switch starts from, uncollected (a run starting above
    // about 4 GB is its own class: the 2D view's garbage, which users meet too).
    {
      const { usedSize, totalSize } = await switchHeap.send('Runtime.getHeapUsage');
      result.switchStartHeapMB = Math.round(usedSize / 1e6);
      result.switchStartCommittedMB = Math.round(totalSize / 1e6);
    }
    result.clickedAt = new Date().toISOString();
    await toggle.click();
    try {
      await answer(
        page.waitForFunction(
          () => performance.getEntriesByName('cityflows:first-frame-3d').length > 0,
          null,
          { timeout: 300_000, polling: 500 },
        ),
        300,
      );
      result.firstFrame3dS = +((performance.now() - clicked) / 1000).toFixed(1);
      result.switchHeapPeakMB = Math.max(...switchHeaps.map(([, mb]) => mb));
      // TASK-523 (Phase E): a place built round the camera completes its walk, trees and street
      // furniture after the first frame; its heap until then, sampled the same way.
      const firstFrameMs = performance.now() - clicked;
      // The frames meanwhile: their intervals, the view drawing as the second part builds.
      // With each, whether the camera moved then or within 300 ms (the orbit below notes when it
      // ends: `orbitEnded`, Infinity while it lasts).
      await answer(
        page.evaluate(() => {
          const held = window as unknown as {
            phase2Frames: number[];
            phase2Moving: boolean[];
            orbitEnded?: number;
          };
          held.phase2Frames = [];
          held.phase2Moving = [];
          let last = performance.now();
          const tick = (t: number) => {
            const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]');
            held.phase2Frames.push(t - last);
            held.phase2Moving.push(t - (held.orbitEnded ?? -Infinity) < 300);
            last = t;
            if (canvas?.dataset.complete === 'false') requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
      );
      const complete = () =>
        answer(
          page.evaluate(
            () =>
              document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')?.dataset
                .complete !== 'false',
          ),
        );
      // --phase2-orbit: the camera orbits its target (right button) for 3 s, then stands 3 s, until
      // the second part is in, and orbits so 5 s once it is: moving frames against moving frames.
      const orbitBox = (await page.locator('canvas[data-view="3d"]').boundingBox())!;
      const orbit = async (ms: number) => {
        const ox = orbitBox.x + orbitBox.width / 2,
          oy = orbitBox.y + orbitBox.height / 2;
        await page.mouse.move(ox, oy);
        await page.evaluate(() => {
          (window as unknown as { orbitEnded: number }).orbitEnded = Infinity;
        });
        await page.mouse.down({ button: 'right' });
        const start = performance.now();
        // Out 120 px and back, each way, whole rounds only: the pointer ends where it went down, so
        // the camera ends each orbit as it began (the steady view is the one the build opened on).
        for (let k = 1; k % 60 !== 1 || k === 1 || performance.now() - start < ms; k++) {
          const u = (k % 60) / 60;
          const offset = u < 0.25 ? u * 4 : u < 0.75 ? 2 - u * 4 : u * 4 - 4;
          await page.mouse.move(ox + 120 * offset, oy);
          await page.waitForTimeout(16);
        }
        await page.mouse.up({ button: 'right' });
        await page.evaluate(() => {
          (window as unknown as { orbitEnded: number }).orbitEnded = performance.now();
        });
      };
      const orbiting = args.includes('--phase2-orbit');
      if (orbiting)
        while (!(await complete())) {
          await orbit(3000);
          for (let w = 0; w < 12 && !(await complete()); w++) await page.waitForTimeout(250);
        }
      await answer(
        page.waitForFunction(
          () =>
            document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')?.dataset
              .complete !== 'false',
          null,
          { timeout: 300_000, polling: 250 },
        ),
        300,
      );
      result.completeS = +((performance.now() - clicked) / 1000).toFixed(1);
      // A focus swapped in as the scene completes: its build's longest steps and the swap's parts.
      Object.assign(
        result,
        await answer(
          page.evaluate(() => {
            const d = document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')!.dataset;
            return { refocus: d.refocus, refocusSteps: d.refocusSteps, swapStages: d.swapStages };
          }),
        ),
      );
      const held = await answer(
        page.evaluate(() => {
          const w = window as unknown as { phase2Frames: number[]; phase2Moving: boolean[] };
          return { frames: w.phase2Frames, moving: w.phase2Moving };
        }),
      );
      const frames = [...held.frames].sort((x, y) => x - y);
      // The moving and the standing frames apart (Phase E's rule: moving against moving, standing
      // under 33 ms).
      const quantiles = (list: number[]) => {
        const sorted = [...list].sort((x, y) => x - y);
        const q = (p: number) =>
          +(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0).toFixed(1);
        return { count: sorted.length, p50Ms: q(0.5), p95Ms: q(0.95), maxMs: q(1) };
      };
      result.completeMovingFrames = quantiles(held.frames.filter((_, i) => held.moving[i]));
      result.completeStillFrames = quantiles(held.frames.filter((_, i) => !held.moving[i]));
      const at = (q: number) =>
        +(frames[Math.min(frames.length - 1, Math.floor(q * frames.length))] ?? 0).toFixed(1);
      result.completeFrames = {
        count: frames.length,
        p50Ms: at(0.5),
        p95Ms: at(0.95),
        maxMs: +(frames.at(-1) ?? 0).toFixed(1),
      };
      // And for 5 s once it is complete, the same view: what the frames cost without the second part.
      const steady = (
        await answer(
          page.evaluate(
            () =>
              new Promise<number[]>((done) => {
                const out: number[] = [];
                const start = performance.now();
                let last = start;
                const tick = (t: number) => {
                  if (t > last) out.push(t - last);
                  last = t;
                  if (t - start < 5000) requestAnimationFrame(tick);
                  else done(out);
                };
                requestAnimationFrame(tick);
              }),
          ),
        )
      ).sort((x, y) => x - y);
      const steadyAt = (q: number) =>
        +(steady[Math.min(steady.length - 1, Math.floor(q * steady.length))] ?? 0).toFixed(1);
      result.steadyFrames = { count: steady.length, p50Ms: steadyAt(0.5), p95Ms: steadyAt(0.95) };
      if (orbiting) {
        // The same orbit once complete: the moving frames without the second part.
        await answer(
          page.evaluate(() => {
            const w = window as unknown as { steadyMoving: number[] };
            w.steadyMoving = [];
            const start = performance.now();
            let last = start;
            const tick = (t: number) => {
              if (t > last) w.steadyMoving.push(t - last);
              last = t;
              if (t - start < 5500) requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          }),
        );
        await orbit(5000);
        await page.waitForTimeout(600);
        result.steadyMovingFrames = quantiles(
          await answer(
            page.evaluate(() => (window as unknown as { steadyMoving: number[] }).steadyMoving),
          ),
        );
        // And at street level (Phase E's 60 fps bar): the camera 50 m up at the flattest pitch
        // over where the view opened (its focus unchanged), 10 s standing and 10 s orbiting.
        const frames = (ms: number) =>
          page.evaluate(
            (ms) =>
              new Promise<number[]>((done) => {
                const out: number[] = [];
                const start = performance.now();
                let last = start;
                const tick = (t: number) => {
                  if (t > last) out.push(t - last);
                  last = t;
                  if (t - start < ms) requestAnimationFrame(tick);
                  else done(out);
                };
                requestAnimationFrame(tick);
              }),
            ms,
          );
        const focusBefore = await answer(
          page.evaluate(() => {
            const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')!;
            const opened = window.cityflows!.view3D!()!.centre;
            const pitch = 10;
            const distanceM = 50 / Math.sin((pitch * Math.PI) / 180);
            const zoom = canvas.clientHeight / (2 * Math.tan((45 * Math.PI) / 360) * distanceM);
            window.cityflows!.setView3D!(opened, zoom, pitch, -90);
            return canvas.dataset.focus ?? '';
          }),
        );
        await page.waitForTimeout(2000);
        const standing = await answer(frames(10_000), 60);
        const orbiting = frames(10_600);
        await orbit(10_000);
        const turning = await answer(orbiting, 60);
        result.streetFrames = {
          still: quantiles(standing),
          moving: quantiles(turning),
          focusKept:
            (await answer(
              page.evaluate(
                () =>
                  document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')!.dataset
                    .focus ?? '',
              ),
            )) === focusBefore,
          view: await answer(page.evaluate(() => window.cityflows!.view3D!())),
        };
        // --street-trace <file>: a Chrome trace of the standing 10 s (frames, GC, scripts, GPU), to
        // find what runs in its long frames: 10 s more standing, apart from the frames above.
        const streetTrace = option('street-trace');
        const browser = page.context().browser();
        if (streetTrace && browser)
          await browser.startTracing(page, {
            path: streetTrace,
            categories: [
              'devtools.timeline',
              'disabled-by-default-devtools.timeline',
              'disabled-by-default-devtools.timeline.frame',
              'v8',
              'v8.execute',
              'disabled-by-default-v8.gc',
              'disabled-by-default-v8.cpu_profiler',
              'blink.user_timing',
              'gpu',
              'viz',
            ],
          });
        if (streetTrace && browser) {
          await page.waitForTimeout(2000);
          const traced = await answer(frames(10_000), 60);
          await answer(browser.stopTracing(), 120);
          (result.streetFrames as Record<string, unknown>).traced = quantiles(traced);
        }
      }
      const after = switchHeaps.filter(([ms]) => ms >= firstFrameMs).map(([, mb]) => mb);
      result.completeHeapPeakMB = after.length ? Math.max(...after) : null;
      const committed = (from: number, to: number) => {
        const mb = switchCommitted.filter(([ms]) => ms >= from && ms < to).map(([, v]) => v);
        return mb.length ? Math.max(...mb) : null;
      };
      result.buildCommittedPeakMB = committed(0, firstFrameMs);
      result.completeCommittedPeakMB = committed(firstFrameMs, Infinity);
    } finally {
      clearInterval(switchSampler);
      result.switchHeaps = switchHeaps;
      await switchHeap.detach().catch(() => {});
    }
    if (cpuSession) {
      const { profile: run } = await cpuSession.send('Profiler.stop');
      writeFileSync(cpu!, JSON.stringify(run));
      const self = new Map<number, number>();
      const gaps = run.timeDeltas ?? [];
      run.samples?.forEach((node, i) => self.set(node, (self.get(node) ?? 0) + (gaps[i] ?? 0)));
      const byName = new Map<string, number>();
      for (const node of run.nodes) {
        const { functionName, url: source, lineNumber, columnNumber } = node.callFrame;
        const key = `${functionName || '(anonymous)'} ${source.replace(/^.*\//, '')}:${lineNumber + 1}:${columnNumber + 1}`;
        byName.set(key, (byName.get(key) ?? 0) + (self.get(node.id) ?? 0));
      }
      console.info(id, 'build cpu, self ms');
      for (const [name, us] of [...byName].sort((a, b) => b[1] - a[1]).slice(0, 25))
        console.info('   ', (us / 1000).toFixed(0), name);
      await cpuSession.detach();
    }
    if (liveSession) {
      const { profile: sampled } = await liveSession.send('HeapProfiler.stopSampling');
      writeFileSync(`${live}-3d.heapprofile`, JSON.stringify(sampled));
      const total = (node: (typeof sampled)['head']): number =>
        node.selfSize + node.children.reduce((sum, child) => sum + total(child), 0);
      console.info(
        id,
        'live from the build at its first frame',
        (total(sampled.head) / 1e6).toFixed(0),
        'MB',
      );
      await liveSession.detach();
    }
    const long = await answer(
      page.evaluate(() => (window as unknown as { longTasks: number[] }).longTasks.slice()),
    );
    result.longTasks = {
      count: long.length,
      over100: long.filter((ms) => ms > 100).length,
      over500: long.filter((ms) => ms > 500).length,
      longestMs: Math.round(Math.max(0, ...long)),
      top: long
        .sort((a, b) => b - a)
        .slice(0, 8)
        .map(Math.round),
    };
    // The build's parts: name, ms from its start, tab heap MB (test builds, render3d/scene.ts).
    result.buildStages = await answer(
      page.evaluate(() =>
        JSON.parse(
          document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')?.dataset
            .buildStages ?? 'null',
        ),
      ),
    );
    // The gate (TASK-523): the build's heap after each part stays under 3.0 GB, garbage included.
    const stageHeaps = ((result.buildStages ?? []) as [string, number, number][]).map((s) => s[2]);
    result.stageHeapPeakMB = stageHeaps.length ? Math.max(...stageHeaps) : null;
    if (build) {
      const { profile: sampled } = await build.send('HeapProfiler.stopSampling');
      writeFileSync(`${profile}-build.heapprofile`, JSON.stringify(sampled));
      const names = new Map<number, string>();
      type Node = (typeof sampled)['head'];
      const walk = (node: Node, path: string[]) => {
        const { functionName, url: source, lineNumber } = node.callFrame;
        const here = [
          ...path,
          `${functionName || '(anonymous)'} ${source.replace(/^.*\//, '')}:${lineNumber + 1}`,
        ];
        names.set(node.id, here.slice(-4).join(' < '));
        for (const child of node.children) walk(child, here);
      };
      walk(sampled.head, []);
      const total = sampled.samples.reduce((sum, { size }) => sum + size, 0);
      console.info(id, 'allocations build', (total / 1e6).toFixed(0), 'MB');
      for (const { size, nodeId } of [...sampled.samples]
        .sort((a, b) => b.size - a.size)
        .slice(0, 15))
        console.info('   ', (size / 1e6).toFixed(1), 'MB block', names.get(nodeId));
      await build.detach();
    }
    // The clock plays on by itself after the build.
    await page.waitForTimeout(5000);
    await allocations('3d');
    const a = await metrics();
    await page.waitForTimeout(5000);
    const b = await metrics();
    result.playsOnIn3d = b.timeS > a.timeS;
    result.clockIn3d = +((b.timeS - a.timeS) / 5).toFixed(2);
    // Playing on in 3D for `--camera-s` (default 180) with the camera moving all the while: pans
    // and zooms, and a run of pans one way far enough to refocus, then back.
    const box = (await page.locator('canvas').last().boundingBox())!;
    const cx = box.x + box.width / 2,
      cy = box.y + box.height / 2;
    const drag = async (dx: number, dy: number) => {
      await page.mouse.move(cx - dx / 2, cy - dy / 2);
      await page.mouse.down();
      await page.mouse.move(cx + dx / 2, cy + dy / 2, { steps: 15 });
      await page.mouse.up();
    };
    const cameraMs = Number(option('camera-s') ?? 180) * 1000;
    // Where the run is, on the page's clock (the long tasks' `startTime`).
    const phase = (name: string) =>
      answer(
        page.evaluate(
          (name) => console.debug('[phase]', name, Math.round(performance.now())),
          name,
        ),
      );
    // --snapshot-before-2d <file>, --snapshot-2d-4s <file> (TASK-523): the page's heap snapshot in
    // 3D just before the switch to 2D, and 4 s after it, streamed to the file (a separate run from
    // the measured one: the snapshot's full collection and its own memory change what follows).
    const heapSnapshot = async (file: string, label: string) => {
      const snap = await page.context().newCDPSession(page);
      const usage = async () =>
        Object.fromEntries(
          Object.entries(await snap.send('Runtime.getHeapUsage')).map(([k, v]) => [
            k,
            Math.round(Number(v) / 1e6),
          ]),
        );
      const before = await usage();
      const stream = createWriteStream(file);
      snap.on('HeapProfiler.addHeapSnapshotChunk', ({ chunk }) => stream.write(chunk));
      await snap.send('HeapProfiler.enable');
      await phase(`snapshot ${label}`);
      const started = performance.now();
      await answer(snap.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }), 600);
      await new Promise<void>((done) => stream.end(done));
      const taken = { before, after: await usage(), ms: Math.round(performance.now() - started) };
      console.info(id, `snapshot ${label}`, JSON.stringify(taken));
      await snap.detach();
      return taken;
    };
    // --camera-cpu-profile <file>: where the main thread's time goes while the camera moves
    // (refocus builds, tiles, frames).
    const cameraCpu = option('camera-cpu-profile');
    const cameraCpuSession = cameraCpu ? await page.context().newCDPSession(page) : undefined;
    if (cameraCpuSession) {
      await cameraCpuSession.send('Profiler.enable');
      await cameraCpuSession.send('Profiler.setSamplingInterval', { interval: 1000 });
      await cameraCpuSession.send('Profiler.start');
    }
    await phase('camera start');
    const cameraStart = performance.now();
    const before = await metrics();
    // --camera-mode continuous: the camera never rests instead. The mouse stays down and pans on
    // a few pixels a frame, turning back every 5 s, as a hand dragging across the map does.
    if (option('camera-mode') === 'continuous') {
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      let x = cx,
        y = cy,
        k = 0;
      while (performance.now() - cameraStart < cameraMs) {
        const side = Math.floor((performance.now() - cameraStart) / 5000) % 2 ? 1 : -1;
        x += side * 6;
        y += side * 2;
        // Back to the middle (the button up and down) before the pointer leaves the canvas.
        if (Math.abs(x - cx) > box.width / 2 - 20) {
          await page.mouse.up();
          x = cx;
          y = cy;
          await page.mouse.move(x, y);
          await page.mouse.down();
        }
        await page.mouse.move(x, y);
        await page.waitForTimeout(16);
        if (++k % 300 === 0) await metrics();
      }
      await page.mouse.up();
    }
    for (let k = 0; performance.now() - cameraStart < cameraMs; k++) {
      const phase = k % 16;
      if (phase < 5) await drag(-700, -250);
      else if (phase < 10) await drag(700, 250);
      else if (phase % 2) await page.mouse.wheel(0, -500);
      else await page.mouse.wheel(0, 500);
      await page.waitForTimeout(400);
      if (k % 8 === 7) await metrics();
    }
    // --pan-out-m <m>: then one way until the 3D focus has moved that far from where it stood, so
    // the switch back to 2D moves the walk detail (TASK-523: the owner's pan, 2D and back).
    const panOutM = Number(option('pan-out-m') ?? 0);
    if (panOutM) {
      const focusAt = () =>
        answer(
          page.evaluate(() =>
            document
              .querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')
              ?.dataset.focus?.split(',')
              .map(Number),
          ),
        );
      const from = await focusAt();
      let moved = 0;
      // Short drags (a long one at the camera's slant can throw the target tens of km), the
      // focus after each logged.
      const path: number[][] = [];
      for (let k = 0; k < 120 && from && moved < panOutM; k++) {
        await drag(-30, -10);
        await page.waitForTimeout(1200);
        const at = await focusAt();
        if (!at) continue;
        moved = Math.hypot(at[0]! - from[0]!, at[1]! - from[1]!);
        path.push(at.map(Math.round));
      }
      result.panOut = { from, path, movedM: Math.round(moved) };
    }
    const after = await metrics();
    await phase('camera end');
    if (cameraCpuSession) {
      const { profile: run } = await answer(cameraCpuSession.send('Profiler.stop'));
      writeFileSync(cameraCpu!, JSON.stringify(run));
      await cameraCpuSession.detach();
    }
    result.clockWhileMoving = +(
      (after.timeS - before.timeS) /
      ((performance.now() - cameraStart) / 1000)
    ).toFixed(2);
    // --back-profile <file>: what the switch back to 2D allocates over its first 10 s.
    const back = option('back-profile');
    const backSession = back ? await page.context().newCDPSession(page) : undefined;
    if (backSession) {
      await backSession.send('HeapProfiler.enable');
      await backSession.send('HeapProfiler.startSampling', {
        samplingInterval: 65536,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      });
    }
    // --trips-cpu-profile <file>: the main thread from the camera's end through the round trips.
    const tripsCpu = option('trips-cpu-profile');
    const tripsCpuSession = tripsCpu ? await page.context().newCDPSession(page) : undefined;
    if (tripsCpuSession) {
      await tripsCpuSession.send('Profiler.enable');
      await tripsCpuSession.send('Profiler.setSamplingInterval', { interval: 1000 });
      await tripsCpuSession.send('Profiler.start');
    }
    // --low-camera <m>: before 2D, the 3D camera low over the ground, as the owner left it close
    // up: about 100 m up at the flattest pitch the controls allow (10 degrees), looking east at a
    // point <m> east of where the 3D view opened (the overview: the square's middle). With <m>
    // 2,500 the focus round that point reaches 1.5 km past the walk-detail area (3 km round the
    // middle), so the 3D view places its own trees and street furniture. The open waits for that
    // refocus to land before going to 2D.
    const lowM = option('low-camera');
    if (lowM !== undefined) {
      await phase('low camera');
      const lowStart = performance.now();
      const { before, target } = await answer(
        page.evaluate((eastM) => {
          const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')!;
          const opened = window.cityflows!.view3D!()!.centre;
          const target = { x: opened.x + eastM, y: opened.y };
          const distanceM = 100 / Math.sin((10 * Math.PI) / 180);
          const zoom = canvas.clientHeight / (2 * Math.tan((45 * Math.PI) / 360) * distanceM);
          window.cityflowsRenderContinuously = true;
          window.cityflows!.setView3D!(target, zoom, 10, -90);
          return { before: canvas.dataset.focus ?? '', target };
        }, Number(lowM)),
      );
      const focus = await answer(
        page.waitForFunction(
          (before) => {
            const now =
              document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')!.dataset.focus;
            return now && now !== before ? now : null;
          },
          before,
          { timeout: 240_000, polling: 250 },
        ),
        250,
      )
        .then((h) => h.jsonValue())
        .catch(() => null);
      const refocusS = +((performance.now() - lowStart) / 1000).toFixed(1);
      await page.waitForTimeout(5000);
      result.lowCamera = {
        target: { x: Math.round(target.x), y: Math.round(target.y) },
        view: await answer(page.evaluate(() => window.cityflows!.view3D!())),
        focusBefore: before,
        focus,
        refocusS: focus === null ? null : refocusS,
      };
      await answer(page.evaluate(() => (window.cityflowsRenderContinuously = false)));
      await phase(`low camera refocused ${focus !== null}`);
    }
    await phase('to 2D');
    // --fill-shots <dir>: how the 2D view fills in after 3D (TASK-523: tile builds are capped a
    // frame): the animation frames and milliseconds from the click until no tile waits, a shot
    // 0.5 s in and one once filled.
    const fillShots = option('fill-shots');
    if (fillShots) {
      mkdirSync(fillShots, { recursive: true });
      await answer(
        page.evaluate(() => {
          const fill = { frames: 0, shownFrame: -1, waited: false, filledFrames: -1, filledMs: -1 };
          (globalThis as { zzFill?: typeof fill }).zzFill = fill;
          const start = performance.now();
          const tick = () => {
            fill.frames++;
            const canvas = document.querySelector<HTMLElement>('canvas[data-tiles]');
            const tiles = canvas?.dataset.tiles;
            const waiting = !!tiles && (JSON.parse(tiles) as { waiting: boolean }).waiting;
            // A view drawn at once (the overview rasters kept through 3D) never waits: it is
            // filled two frames after the 2D canvas shows.
            if (fill.shownFrame < 0 && canvas?.checkVisibility()) fill.shownFrame = fill.frames;
            if (waiting) fill.waited = true;
            else if (fill.waited || (fill.shownFrame >= 0 && fill.frames - fill.shownFrame >= 2)) {
              fill.filledFrames = fill.frames;
              fill.filledMs = Math.round(performance.now() - start);
              return;
            }
            if (performance.now() - start < 120_000) requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
      );
    }
    // TASK-523: the three moments whose committed and used heaps the coordinator compares (3D
    // steady before the switch, 4 s into 2D, 3D steady after the return), marked for the sidecar.
    await phase('3D steady before to 2D');
    const snapshotBefore2d = option('snapshot-before-2d');
    if (snapshotBefore2d)
      result.snapshotBefore2d = await heapSnapshot(snapshotBefore2d, 'before to 2D');
    const snapshot2d4s = option('snapshot-2d-4s');
    await toggle.click();
    const plus4 = page.waitForTimeout(4000).then(async () => {
      await phase('to 2D +4 s');
      if (snapshot2d4s) result.snapshot2d4s = await heapSnapshot(snapshot2d4s, 'to 2D +4 s');
    });
    if (snapshot2d4s) await plus4;
    const earlyShot = fillShots
      ? page
          .waitForTimeout(500)
          .then(() => page.screenshot({ path: join(fillShots, `${id}-to2d-0.5s.png`) }))
          .catch((error: unknown) => console.info(id, 'fill shot failed', String(error)))
      : undefined;
    // --live-profile-moved (with --live-profile-2d and --detail-move): both profiles start again
    // at their stop and end once the detail move has landed, to <prefix>-page-moved and
    // <prefix>-worker-moved: what the move added and kept.
    const moved2d = !!live2dSession && args.includes('--live-profile-moved');
    let movedWorker: Awaited<ReturnType<typeof workerTarget>> | undefined;
    if (live2dSession) {
      await page.waitForTimeout(10_000);
      await answer(live2dSession.send('HeapProfiler.collectGarbage'), 120);
      const { profile: sampled } = await answer(live2dSession.send('HeapProfiler.stopSampling'));
      writeFileSync(`${live2d}-page.heapprofile`, JSON.stringify(sampled));
      if (moved2d)
        await live2dSession.send('HeapProfiler.startSampling', { samplingInterval: 131072 });
      else await live2dSession.detach();
      liveSites(id, 'page live 10 s into 2D after 3D', sampled);
      // The worker's, if it answers; the rest of the open goes on either way.
      try {
        const worker = await answer(live2dWorker!);
        await answer(worker.call('HeapProfiler.collectGarbage'), 120);
        const { profile: inWorker } = (await answer(worker.call('HeapProfiler.stopSampling'))) as {
          profile: { head: HeapNode };
        };
        writeFileSync(`${live2d}-worker.heapprofile`, JSON.stringify(inWorker));
        if (moved2d) {
          await worker.call('HeapProfiler.startSampling', { samplingInterval: 131072 });
          movedWorker = worker;
        } else await worker.detach();
        liveSites(id, 'worker live 10 s into 2D after 3D', inWorker);
      } catch (error) {
        console.info(id, 'worker live profile failed', String(error));
      }
      await phase('live profiles in 2D');
    }
    if (fillShots) {
      await earlyShot;
      await answer(
        page.waitForFunction(
          () =>
            ((globalThis as { zzFill?: { filledFrames: number } }).zzFill?.filledFrames ?? -1) >= 0,
          null,
          { timeout: 120_000, polling: 250 },
        ),
        150,
      ).catch(() => undefined);
      result.fill = await answer(
        page.evaluate(() => (globalThis as { zzFill?: unknown }).zzFill ?? null),
      );
      console.info(id, 'to 2D fill', JSON.stringify(result.fill));
      await page.screenshot({ path: join(fillShots, `${id}-to2d-filled.png`) });
      await phase('to 2D filled');
    }
    // --detail-move: in 2D, in to street zoom and on until the walk detail moves (it moves only
    // in 2D, at street zoom, 1.5 km on: TASK-523, the owner's pan, 2D and back).
    if (args.includes('--detail-move')) {
      const moves = () =>
        answer(
          page.evaluate(() =>
            performance
              .getEntriesByName('cityflows:detail-move')
              .map((e) => Math.round(e.startTime))
              .join(),
          ),
        );
      const was = await moves();
      await page.waitForTimeout(2000);
      // --move-cpu-profile <file>: the main thread from the first step in to the move landing.
      const moveCpu = option('move-cpu-profile');
      const moveCpuSession = moveCpu ? await page.context().newCDPSession(page) : undefined;
      if (moveCpuSession) {
        await moveCpuSession.send('Profiler.enable');
        await moveCpuSession.send('Profiler.setSamplingInterval', { interval: 1000 });
        await moveCpuSession.send('Profiler.start');
      }
      // --move-alloc-profile <file>: what the main thread allocates over the same window, every
      // object kept (collected or not), so the largest single allocations show.
      const moveAlloc = option('move-alloc-profile');
      const moveAllocSession = moveAlloc ? await page.context().newCDPSession(page) : undefined;
      if (moveAllocSession) {
        await moveAllocSession.send('HeapProfiler.enable');
        await moveAllocSession.send('HeapProfiler.startSampling', {
          samplingInterval: 32768,
          includeObjectsCollectedByMajorGC: true,
          includeObjectsCollectedByMinorGC: true,
        });
      }
      await page.mouse.move(cx, cy);
      const steps: string[] = [];
      let moved = false;
      for (let k = 0; k < 24 && !moved; k++) {
        if (k < 3) {
          await page.mouse.wheel(0, -500);
          steps.push('in');
        } else {
          await drag(-700, -250);
          steps.push('pan');
        }
        await page.waitForTimeout(1500);
        moved = (await moves()) !== was;
      }
      // The move's own wall time, once it has landed (its measure ends when the engine has it).
      const landed = await answer(
        page.waitForFunction(
          () => performance.getEntriesByName('cityflows:detail-move')[0]?.duration,
          null,
          { timeout: 120_000, polling: 250 },
        ),
        130,
      )
        .then((h) => h.jsonValue())
        .catch(() => null);
      result.detailMove = { steps, moved, ms: landed === null ? null : Math.round(landed) };
      if (moveCpuSession || moveAllocSession) await page.waitForTimeout(3000);
      if (moveCpuSession) {
        const { profile: run } = await answer(moveCpuSession.send('Profiler.stop'), 120);
        writeFileSync(moveCpu!, JSON.stringify(run));
        await moveCpuSession.detach();
      }
      if (moveAllocSession) {
        const { profile: sampled } = await answer(
          moveAllocSession.send('HeapProfiler.stopSampling'),
          120,
        );
        writeFileSync(moveAlloc!, JSON.stringify(sampled));
        await moveAllocSession.detach();
      }
      await phase(`detail moved ${moved}`);
    }
    if (moved2d && live2dSession) {
      await answer(live2dSession.send('HeapProfiler.collectGarbage'), 120);
      const { profile: sampled } = await answer(live2dSession.send('HeapProfiler.stopSampling'));
      writeFileSync(`${live2d}-page-moved.heapprofile`, JSON.stringify(sampled));
      await live2dSession.detach();
      liveSites(id, 'page live from the move, after it landed', sampled);
      try {
        if (movedWorker) {
          await answer(movedWorker.call('HeapProfiler.collectGarbage'), 120);
          const { profile: inWorker } = (await answer(
            movedWorker.call('HeapProfiler.stopSampling'),
          )) as { profile: { head: HeapNode } };
          writeFileSync(`${live2d}-worker-moved.heapprofile`, JSON.stringify(inWorker));
          await movedWorker.detach();
          liveSites(id, 'worker live from the move, after it landed', inWorker);
        }
      } catch (error) {
        console.info(id, 'worker live profile after the move failed', String(error));
      }
      await phase('live profiles after the move');
    }
    await page.waitForTimeout(10_000);
    if (backSession) {
      const { profile: sampled } = await answer(backSession.send('HeapProfiler.stopSampling'));
      writeFileSync(back!, JSON.stringify(sampled));
      await backSession.detach();
    }
    await metrics();
    // --snapshot-2d <file>: the page's heap snapshot in 2D after 3D (what 2D keeps of the 3D
    // view), streamed to the file; the snapshot's own full collection splits live from garbage.
    const snapshot2d = option('snapshot-2d');
    if (snapshot2d) {
      const snap = await page.context().newCDPSession(page);
      const usage = async () =>
        Object.fromEntries(
          Object.entries(await snap.send('Runtime.getHeapUsage')).map(([k, v]) => [
            k,
            Math.round(Number(v) / 1e6),
          ]),
        );
      const before = await usage();
      const file = createWriteStream(snapshot2d);
      snap.on('HeapProfiler.addHeapSnapshotChunk', ({ chunk }) => file.write(chunk));
      await snap.send('HeapProfiler.enable');
      await phase('snapshot');
      const started = performance.now();
      await snap.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
      await new Promise<void>((done) => file.end(done));
      result.snapshot2d = {
        before,
        after: await usage(),
        ms: Math.round(performance.now() - started),
      };
      console.info(id, 'snapshot in 2D', JSON.stringify(result.snapshot2d));
      await snap.detach();
    }
    // --return-profile <file>: what the switch back to 3D allocates over its first 15 s.
    const ret = option('return-profile');
    const returnSession = ret ? await page.context().newCDPSession(page) : undefined;
    if (returnSession) {
      await returnSession.send('HeapProfiler.enable');
      await returnSession.send('HeapProfiler.startSampling', {
        samplingInterval: 65536,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      });
    }
    await phase('to 3D');
    // After a detail move the return rebuilds: its end, which can come after the 15 s.
    const rebuilt = new Promise<number>((done) => {
      const onEnd = (message: { text: () => string }) => {
        const end = /^\[3d-build\] end (\d+)/.exec(message.text());
        if (!end) return;
        page.off('console', onEnd);
        done(Number(end[1]));
      };
      page.on('console', onEnd);
    });
    await toggle.click();
    await page.waitForTimeout(15_000);
    if (returnSession) {
      const { profile: sampled } = await answer(returnSession.send('HeapProfiler.stopSampling'));
      writeFileSync(ret!, JSON.stringify(sampled));
      await returnSession.detach();
    }
    if (args.includes('--detail-move')) {
      // The rebuild's wall time, then 20 s more in 3D, so that an outside recorder's last trace
      // segment (15 s each, delivered at its end) covers the rebuild before the browser closes.
      result.returnBuildMs = await answer(rebuilt, 180).catch(() => null);
      await page.waitForTimeout(20_000);
      await phase('3D steady after the return');
    }
    await plus4;
    const end = await metrics();
    result.endH = +(end.timeS / 3600).toFixed(3);
    result.drivingAtEnd = end.driving;
    // --round-trips N: N more 2D/3D round trips, the main thread's heap after each view has
    // settled 15 s and a full collection (MB used: what the views keep, trip by trip).
    const trips = Number(option('round-trips') ?? 0);
    if (trips) {
      const settled = await page.context().newCDPSession(page);
      const used = async () => {
        await page.waitForTimeout(15_000);
        await phase('full collection');
        await answer(settled.send('HeapProfiler.collectGarbage'));
        const { usedSize } = await answer(settled.send('Runtime.getHeapUsage'));
        return Math.round(usedSize / 1e6);
      };
      const kept: number[][] = [[await used()]];
      for (let trip = 0; trip < trips; trip++) {
        await phase('trip to 2D');
        await toggle.click();
        const in2d = await used();
        await phase('trip to 3D');
        await toggle.click();
        kept.push([in2d, await used()]);
      }
      result.roundTripsMB = kept;
      await settled.detach();
    }
    if (tripsCpuSession) {
      const { profile: run } = await answer(tripsCpuSession.send('Profiler.stop'));
      writeFileSync(tripsCpu!, JSON.stringify(run));
      await tripsCpuSession.detach();
    }
    result.crashed = false;
  } catch (error) {
    result.crashed = String(error);
  } finally {
    clearInterval(sample);
  }
  result.heapPeakMB = Math.max(...heaps);
  result.heaps = heaps;
  console.info(id, 'switch', JSON.stringify(result));
  return result;
}

/** A sampling heap profile's node: its frame, the bytes sampled there and its callees. */
interface HeapNode {
  callFrame: { functionName: string; url: string; lineNumber: number };
  selfSize: number;
  children: HeapNode[];
}

/** A live sampling heap profile's total and its 30 largest sites (the innermost three frames). */
function liveSites(id: string, label: string, sampled: { head: HeapNode }) {
  const sites = new Map<string, number>();
  let total = 0;
  const walk = (node: HeapNode, path: string[]) => {
    const { functionName, url: source, lineNumber } = node.callFrame;
    const here = [
      ...path,
      `${functionName || '(anonymous)'} ${source.replace(/^.*\//, '')}:${lineNumber + 1}`,
    ];
    total += node.selfSize;
    if (node.selfSize) {
      const key = here.slice(-3).join(' < ');
      sites.set(key, (sites.get(key) ?? 0) + node.selfSize);
    }
    for (const child of node.children) walk(child, here);
  };
  walk(sampled.head, []);
  console.info(id, label, (total / 1e6).toFixed(0), 'MB');
  for (const [site, bytes] of [...sites].sort((a, b) => b[1] - a[1]).slice(0, 30))
    console.info('   ', (bytes / 1e6).toFixed(0), 'MB', site);
}

/** The page's dedicated worker (the sim) as a DevTools target, through the page's auto-attached
 * worker target: `call` sends it a command, `detach` lets it go. Resolves once the worker exists. */
async function workerTarget(page: Page) {
  const session = await page.context().newCDPSession(page);
  const attached = new Promise<string>((done) =>
    session.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
      if (targetInfo.type === 'worker') done(sessionId);
    }),
  );
  await session.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: false,
  });
  const sessionId = await attached;
  const pending = new Map<
    number,
    (reply: { result?: unknown; error?: { message: string } }) => void
  >();
  session.on('Target.receivedMessageFromTarget', ({ message }) => {
    const reply = JSON.parse(message) as {
      id?: number;
      result?: unknown;
      error?: { message: string };
    };
    if (reply.id !== undefined) pending.get(reply.id)?.(reply);
  });
  let next = 1;
  const call = (method: string, params: object = {}) =>
    new Promise<unknown>((done, fail) => {
      const id = next++;
      pending.set(id, (reply) => {
        pending.delete(id);
        if (reply.error) fail(new Error(`${method}: ${reply.error.message}`));
        else done(reply.result);
      });
      void session.send('Target.sendMessageToTarget', {
        sessionId,
        message: JSON.stringify({ id, method, params }),
      });
    });
  return { call, detach: () => session.detach() };
}

/** TASK-523 (sim speed): a CPU profile of the page's dedicated worker (the sim); `stop()` ends it. */
async function workerProfiler(page: Page) {
  const { call, detach } = await workerTarget(page);
  await call('Profiler.enable');
  await call('Profiler.setSamplingInterval', { interval: 500 });
  await call('Profiler.start');
  return {
    async stop() {
      const { profile } = (await call('Profiler.stop')) as { profile: CpuProfile };
      await detach();
      return profile;
    },
  };
}

interface CpuProfile {
  nodes: {
    id: number;
    callFrame: { functionName: string; url: string; lineNumber: number };
    hitCount?: number;
    children?: number[];
  }[];
  startTime: number;
  endTime: number;
}

/** A CPU profile's share of the time by function: self, and inclusive (each name counted once a
 * stack), the 25 largest of each. */
function profileSummary(profile: CpuProfile) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const total = profile.nodes.reduce((sum, node) => sum + (node.hitCount ?? 0), 0);
  const self = new Map<string, number>();
  const inclusive = new Map<string, number>();
  const name = (node: CpuProfile['nodes'][number]) =>
    `${node.callFrame.functionName || '(anonymous)'} ${node.callFrame.url.split('/').pop()}:${node.callFrame.lineNumber}`;
  const walk = (id: number, stack: Set<string>) => {
    const node = byId.get(id)!;
    const key = name(node);
    const hits = node.hitCount ?? 0;
    self.set(key, (self.get(key) ?? 0) + hits);
    const fresh = !stack.has(key);
    if (fresh) stack.add(key);
    for (const key of stack) inclusive.set(key, (inclusive.get(key) ?? 0) + hits);
    for (const child of node.children ?? []) walk(child, stack);
    if (fresh) stack.delete(key);
  };
  walk(profile.nodes[0]!.id, new Set());
  const top = (map: Map<string, number>) =>
    [...map]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([key, hits]) => `${((hits / total) * 100).toFixed(1)} % ${key}`);
  return {
    wallS: (profile.endTime - profile.startTime) / 1e6,
    self: top(self),
    inclusive: top(inclusive),
  };
}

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
  // --far-field meso (TASK-523, Phase E): the scenario's far field, set before the run restarts.
  const farField = option('far-field');
  if (farField) {
    const applied = await page.evaluate(
      (value) => window.cityflows!.setSimParams!({ farField: value as 'micro' | 'meso' }),
      farField,
    );
    const { farField: field } = await page.evaluate(() => window.cityflows!.metrics());
    console.info(
      id,
      'far field',
      JSON.stringify({
        busyAtCall: applied.busyAtCall,
        farField: applied.simParams.farField,
        queues: field ?? null,
      }),
    );
    // The view may send the camera's focus after the restart: the far field 2 s on.
    await page.waitForTimeout(2000);
    const { farField: later } = await page.evaluate(() => window.cityflows!.metrics());
    // Whether the page draws frames: the view sends the camera's focus from its frame loop, and
    // Chrome stops the frames of a window that other windows cover.
    const frames = await page.evaluate(
      () =>
        new Promise<string>((done) => {
          const timeout = setTimeout(() => done('no frame in 2 s'), 2000);
          requestAnimationFrame(() => {
            clearTimeout(timeout);
            done('drawing');
          });
        }),
    );
    const trace = await page.evaluate(() => window.cityflows!.focusTrace?.() ?? null);
    console.info(
      id,
      'far field 2 s on',
      JSON.stringify({ ...(later ?? {}), frames, focusTrace: trace?.slice(-4) ?? null }),
    );
    // Phase E: a focus over the cap (4 km and the cell the snap adds, a side) measures something
    // else than the page's far field: stop here.
    if ((later?.focusCells ?? 0) > 25)
      throw new Error(`far field focus over the cap: ${later?.focusCells} cells`);
  }
  const metrics = () =>
    page.evaluate(async () => {
      const { timeS, trips, farField } = await window.cityflows!.metrics();
      return {
        timeS,
        trips,
        queuedFar: farField?.queued ?? null,
        farRoads: farField?.farRoads ?? null,
        focusCells: farField?.focusCells ?? null,
        drawnOverlaps: farField?.drawnOverlaps ?? null,
        fullLanes: farField?.fullLanes ?? null,
        joinedFull: farField?.joinedFull ?? null,
        drawnTooClose: farField?.drawnTooClose ?? null,
        busiest: farField?.busiest ?? null,
      };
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
  const stepped: {
    untilH: number;
    speed: number;
    driving: number;
    queuedOrigin: number;
    queuedFar: number | null;
    farRoads: number | null;
    drawnOverlaps: number | null;
    fullLanes: number | null;
    joinedFull: { forced: number; late: number } | null;
    drawnTooClose: number | null;
  }[] = [];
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
      queuedFar: now.queuedFar,
      farRoads: now.farRoads,
      drawnOverlaps: now.drawnOverlaps,
      fullLanes: now.fullLanes,
      joinedFull: now.joinedFull,
      drawnTooClose: now.drawnTooClose,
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
      queuedFar: end.queuedFar,
      drawnOverlaps: end.drawnOverlaps,
      fullLanes: end.fullLanes,
      joinedFull: end.joinedFull,
      drawnTooClose: end.drawnTooClose,
      tabHeapMB: Math.round(await tabHeapMB()),
    };
    console.info(id, 'browser-sim', label, JSON.stringify(result));
    return result;
  };
  const speeds = await speedOptions(page);
  const fastest = Math.max(...speeds);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  // TASK-523 (sim speed): --browser-sim-speeds 5,20 plays each of these in 2D in turn, and stops.
  const only = option('browser-sim-speeds');
  if (only) {
    const played: Record<string, Awaited<ReturnType<typeof play>>> = {};
    // --worker-profile <prefix>: the worker's CPU profile while each speed plays.
    const prefix = option('worker-profile');
    for (const speed of only.split(',')) {
      await chooseSpeed(page, speed);
      const profiled = prefix ? await workerProfiler(page) : undefined;
      played[`x${speed}`] = await play(`x${speed} 2d`);
      if (profiled) {
        const profile = await profiled.stop();
        writeFileSync(`${prefix}-x${speed}.cpuprofile`, JSON.stringify(profile));
        console.info(id, `worker profile x${speed}`, JSON.stringify(profileSummary(profile)));
      }
    }
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    // --far-shot <png> (Phase E): the far road with the most queued cars, in frames: the region
    // zoomed out (queued cars drawn as the far field), then zoomed to that road paused, after 3 s
    // and after 30 s playing at x1 (the camera's focus moves there, once a second, and a queued
    // car on a road now near finishes it as a queue and joins the lanes at its end).
    const farShot = option('far-shot');
    if (farShot) {
      const base = farShot.replace(/\.png$/, '');
      const frame = async (name: string) => {
        const path = `${base}-${name}.png`;
        await page.screenshot({ path });
        const { focusCells, queuedFar, drawnOverlaps, timeS } = await metrics();
        const trace = await page.evaluate(() => window.cityflows!.focusTrace?.().at(-1) ?? null);
        console.info(
          id,
          'far shot',
          JSON.stringify({
            frame: name,
            atH: +(timeS / 3600).toFixed(4),
            focusCells,
            queuedFar,
            drawnOverlaps,
            focus: trace,
            path,
          }),
        );
      };
      const { busiest } = await metrics();
      console.info(id, 'far shot road', JSON.stringify(busiest));
      await frame('region');
      if (busiest) {
        // In until a metre is 3 px (cars draw as bodies from `style.detailZoom`, 1.45), keeping
        // the road under the pointer.
        const zoom = () =>
          page.evaluate((p) => {
            const a = window.cityflows!.worldToScreen!(p);
            const b = window.cityflows!.worldToScreen!({ x: p.x + 100, y: p.y });
            return { at: a, pxPerM: Math.hypot(b.x - a.x, b.y - a.y) / 100 };
          }, busiest);
        for (let i = 0; i < 40; i++) {
          const { at, pxPerM } = await zoom();
          if (pxPerM >= 3) break;
          await page.mouse.move(at.x, at.y);
          await page.mouse.wheel(0, -500);
          await page.waitForTimeout(250);
        }
        console.info(id, 'far shot zoom', JSON.stringify((await zoom()).pxPerM));
        await page.waitForTimeout(1500);
        await frame('road-paused');
        await chooseSpeed(page, 1);
        await page.getByRole('button', { name: 'Play', exact: true }).click();
        await page.waitForTimeout(3000);
        await frame('road-3s');
        await page.waitForTimeout(27_000);
        await frame('road-30s');
        await page.getByRole('button', { name: 'Pause', exact: true }).click();
      }
    }
    return { browserSim: { dtS, stepped, played }, browserSimErrors: errors };
  }
  const x1 = await play('x1 2d');
  await chooseSpeed(page, fastest);
  const fast2d = await play(`x${fastest} 2d`);
  // The switch to 3D with the clock running: the tab's heap every 2 s, and a crash ends the run.
  const switchMs = performance.now();
  const heaps: { s: number; mb: number }[] = [];
  const sampler = setInterval(() => {
    tabHeapMB()
      .then((mb) => {
        heaps.push({ s: Math.round((performance.now() - switchMs) / 1000), mb: Math.round(mb) });
        console.info(id, 'browser-sim 3d switch heap', JSON.stringify(heaps.at(-1)));
      })
      .catch(() => {});
  }, 2000);
  await page.getByRole('button', { name: '3D', exact: true }).click();
  const crashed = await Promise.race([
    page
      .waitForFunction(
        () => performance.getEntriesByName('cityflows:first-frame-3d').length > 0,
        null,
        { timeout: 900_000, polling: 250 },
      )
      .then(() => false),
    new Promise<boolean>((done) => page.once('crash', () => done(true))),
  ]).finally(() => clearInterval(sampler));
  if (crashed) {
    const atS = Math.round((performance.now() - switchMs) / 1000);
    console.info(id, 'browser-sim tab crashed switching to 3D', JSON.stringify({ atS, heaps }));
    return {
      browserSim: {
        dtS,
        stepped,
        played: { x1, [`x${fastest}`]: fast2d },
        crashed3d: { atS, heaps },
      },
      browserSimErrors: errors,
    };
  }
  const fast3d = await play(`x${fastest} 3d`);
  await chooseSpeed(page, 1);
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
    // Per worktree: worktrees share one node_modules through junctions, and one agent's build
    // replaced another's under its running server (2026-12-13).
    const outDir = resolve('node_modules/.cache', `region-perf-build-${basename(process.cwd())}`);
    const vite = resolve('node_modules/vite/bin/vite.js');
    const built = spawnSync(
      process.execPath,
      // --readable-build (Phase E): unminified, with source maps, so a worker profile names the
      // engine's own functions. Bench only.
      [
        vite,
        'build',
        '--mode',
        'test',
        '--outDir',
        outDir,
        ...(args.includes('--readable-build') ? ['--minify', 'false', '--sourcemap'] : []),
      ],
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
  const launch = () =>
    chromium.launch({
      ...(option('channel') ? { channel: option('channel') } : {}),
      // --headed: a visible window, as the owner's Chrome runs (the acceptance runs are headed).
      headless: !args.includes('--headed'),
      args: [
        '--use-angle=d3d11',
        '--enable-gpu',
        '--ignore-gpu-blocklist',
        '--disable-gpu-vsync',
        '--disable-frame-rate-limit',
        '--enable-precise-memory-info',
        // A headed window keeps drawing frames when other windows cover it (Chrome on Windows
        // stops them otherwise), as the owner's window in front does.
        '--disable-features=CalculateNativeWinOcclusion',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        // --cdp-port: an outside DevTools client can read the worker's heap too.
        ...(option('cdp-port') ? [`--remote-debugging-port=${option('cdp-port')}`] : []),
        // --trace-gc: every collection of every isolate, sizes before and after, on Chrome's
        // stdout (run with DEBUG=pw:browser to see it).
        ...(args.includes('--trace-gc') ? ['--js-flags=--trace-gc'] : []),
        // --chrome-log <file>: Chrome's own log, where a V8 out-of-memory is named.
        ...(option('chrome-log')
          ? ['--enable-logging', '--v=0', `--log-file=${option('chrome-log')}`]
          : []),
      ],
    });
  // TASK-523: when the browser goes, when and how (its stderr and exit code are on DEBUG=pw:browser).
  const watched = (launched: Browser) => {
    const at = performance.now();
    launched.on('disconnected', () =>
      console.info(
        `browser disconnected ${((performance.now() - at) / 1000).toFixed(1)} s after launch`,
      ),
    );
    return launched;
  };
  let browser = browserWanted ? watched(await launch()) : undefined;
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
      const switchH = option('switch-test');
      if (browser && switchH) {
        const opens: Record<string, unknown>[] = [];
        // TASK-523: one new try when the page or browser closes within 30 s of the open (hold P,
        // 15 Dec: the browser closed 5 s after its launch, with nothing to say why).
        let retried = false;
        for (let k = 0; k < Number(option('opens') ?? 1); k++) {
          if (!browser.isConnected()) browser = watched(await launch());
          const opened = performance.now();
          const context = await browser.newContext({
            viewport: { width: 1920, height: 1080 },
            deviceScaleFactor: 1,
            colorScheme: 'light',
          });
          await context.addInitScript(() => localStorage.setItem('cityflows.hints', 'done'));
          // --build-idle-ms <ms>: the sliced 3D build's rest after each part (render3d/scene.ts).
          const idle = option('build-idle-ms');
          if (idle !== undefined)
            await context.addInitScript(
              (ms) => localStorage.setItem('cityflows.buildIdleMs', ms),
              idle,
            );
          const page = await context.newPage();
          page.setDefaultTimeout(3_600_000);
          page.on('close', () =>
            console.info(
              `page closed ${((performance.now() - opened) / 1000).toFixed(1)} s after the open`,
            ),
          );
          page.on('crash', () =>
            console.info(
              `page crashed ${((performance.now() - opened) / 1000).toFixed(1)} s after the open`,
            ),
          );
          try {
            opens.push(
              await measureSwitch(
                page,
                url!,
                id,
                Number(switchH),
                Number(option('switch-speed') ?? 0),
                option('alloc-profile') && Number(option('opens') ?? 1) > 1
                  ? `${option('alloc-profile')}-o${k + 1}`
                  : option('alloc-profile'),
                // --collect-before-switch <opens>: those opens (from 1, comma separated).
                (option('collect-before-switch') ?? '').split(',').includes(String(k + 1)),
              ),
            );
          } catch (error) {
            const s = (performance.now() - opened) / 1000;
            if (!retried && s < 30 && /closed|crash/i.test(String(error))) {
              retried = true;
              console.info(
                `open ${k + 1} ended after ${s.toFixed(1)} s (${String(error)}); browser connected: ${browser.isConnected()}; once more`,
              );
              await context.close().catch(() => {});
              k--;
              continue;
            }
            opens.push({ error: String(error) });
          }
          await context.close().catch(() => {});
        }
        // TASK-523: the build's page heap after each part (`usedJSHeapSize`: the page's V8 heap
        // and its `ArrayBuffer`s, garbage included, no worker), a watch figure; the gate is the
        // page's and worker's heap after full collections (--trace-gc, findings entry 48).
        const peaks = opens.map((o) => o.stageHeapPeakMB as number | null | undefined);
        console.info(id, 'stage heap peaks (watch, MB):', JSON.stringify(peaks));
        stage('switch', { opens });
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
