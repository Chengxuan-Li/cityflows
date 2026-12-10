import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { chromium, type Page } from '@playwright/test';
import { qualityPresets, weatherPresets, type VisualSettings } from '../src/render/lighting';
import { railFrameTiming } from '../tests/e2e/rail-frame-timing';

// TASK-510: the frame cost of each 3D effect at London City and Munich, with the canvas at
// 1920 x 1080, and pictures of the effects. Chromium runs on the GPU (ANGLE on Direct3D 11; the
// renderer is in the report) without vsync or a frame-rate cap, so
// the interval between animation frames is the frame's whole cost (CPU and GPU), not the display's
// refresh. Each round draws every variant once in turn (`frames` frames after `warm`), so drift on
// the machine falls on all of them; the report gives each variant's median over the rounds.
// Usage: node --experimental-strip-types --import ./bench/register.ts bench/visual-fx.ts <out-dir>
//   [--rounds N] [--frames N] [--places london-city-airport,munich] [--shots-only] [--dark]
//   [--set water] [--orbit] [--night] [--at name:x,y,zoom,pitch,bearing;...]
// TASK-512: --set water measures the water's looks against TASK-510's Balanced (flat water);
// --orbit turns the camera 0.1 degree a frame while sampling, so whatever is drawn only when the
// view changes (the reflected scene) is drawn every frame; --night shoots and times at night;
// --at adds the named views and shoots them instead of the first framing, close and far views.
//   [--weather] [--views timed,far] [--shot-views timed,close,far,inside,low]
// TASK-511: --weather measures each weather preset at Balanced instead, with its clouds and rain
// or snow and without them, against Balanced's clear day, and shoots each preset in each view.
// TASK-513: --season measures the seasonal trees (winter and autumn) and the snow cover against
// the same day without them, and shoots each season, the snow and the noon shadows.
// TASK-517: --paired N times the variants in N cycles of short turns instead of rounds (see
// `pairedSample`); --only a,b keeps the named variants; --no-shots skips the pictures.
// Set CITYFLOWS_SHOTS_URL to use a running `vite --mode test` server.

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const out = resolve(args[0] ?? '');
if (!args[0] || args[0].startsWith('--')) throw new Error('Usage: bench/visual-fx.ts <out-dir>');
const rounds = Number(option('rounds') ?? 5);
const frames = Number(option('frames') ?? 240);
const warm = 40;
const places = (option('places') ?? 'london-city-airport,munich').split(',');
const shotsOnly = args.includes('--shots-only');
const weatherMode = args.includes('--weather');
const seasonMode = args.includes('--season');
const timedViews = (option('views') ?? 'timed').split(',');
const shotViews = option('shot-views')?.split(',');

const orbit = args.includes('--orbit');
const water = option('set') === 'water';
const night = args.includes('--night') ? ({ mode: 'night' } as const) : {};

/** TASK-512: TASK-510's Balanced (flat water), reflective water, and the reflected scene too. */
const waterVariants: Record<string, Partial<VisualSettings>> = {
  base: { ...qualityPresets.balanced, water: 'flat', waterScene: false, ...night },
  water: { ...qualityPresets.balanced, water: 'reflective', waterScene: false, ...night },
  scene: { ...qualityPresets.balanced, water: 'reflective', waterScene: true, ...night },
};

const off = { toneMapping: 'off', sky: false, haze: false, focalBlur: false } as const;
/** TASK-511: Balanced's clear day, then each preset with its clouds and rain or snow, and without;
 * rain and snow also with their clouds alone, so the two effects' costs part. */
const weatherVariants: Record<string, Partial<VisualSettings>> = {
  base: { ...qualityPresets.balanced, weather: 'clear' },
  ...Object.fromEntries(
    weatherPresets
      .filter((w) => w !== 'clear')
      .flatMap((weather) => [
        [weather, { ...qualityPresets.balanced, weather, clouds: true, precipitation: true }],
        [
          `${weather}-plain`,
          { ...qualityPresets.balanced, weather, clouds: false, precipitation: false },
        ],
        ...(weather === 'rain' || weather === 'snow'
          ? [
              [
                `${weather}-clouds`,
                { ...qualityPresets.balanced, weather, clouds: true, precipitation: false },
              ],
            ]
          : []),
      ]),
  ),
};
/** Balanced's quality with no effect, then each effect alone, then all of them. */
const effectVariants: Record<string, Partial<VisualSettings>> = {
  base: { ...qualityPresets.balanced, ...off },
  tone: { ...qualityPresets.balanced, ...off, toneMapping: 'highlights' },
  sky: { ...qualityPresets.balanced, ...off, sky: true },
  haze: { ...qualityPresets.balanced, ...off, haze: true },
  blur: { ...qualityPresets.balanced, ...off, focalBlur: true, blurStrength: 1 },
  // The new Balanced: tone mapping, the sky and the haze, without the blur.
  balanced: { ...qualityPresets.balanced, blurStrength: 1 },
  all: {
    ...qualityPresets.balanced,
    toneMapping: 'highlights',
    sky: true,
    haze: true,
    focalBlur: true,
    blurStrength: 1,
  },
};
/** TASK-513: Balanced as TASK-511 left it, then each season effect with and without it: the trees
 * on a winter and an autumn day at both places (Munich and London City: 15 January and 1 November),
 * and the snow cover under the snow preset (the fall off, so the cover alone differs). */
/** Settings merge into the view's: each variant names its whole day. */
const day513: Partial<VisualSettings> = {
  ...qualityPresets.balanced,
  mode: 'day',
  date: '2026-03-21',
  weather: 'clear',
};
const before511 = { ...day513, seasonalTrees: false, snowCover: false };
const seasonDates = {
  spring: '2026-04-20',
  summer: '2026-07-15',
  autumn: '2026-11-01',
  winter: '2026-01-15',
} as const;
const seasonVariants: Record<string, Partial<VisualSettings>> = {
  base: before511,
  winter: { ...day513, date: seasonDates.winter, snowCover: false },
  'winter-plain': { ...before511, date: seasonDates.winter },
  autumn: { ...day513, date: seasonDates.autumn, snowCover: false },
  'autumn-plain': { ...before511, date: seasonDates.autumn },
  snow: { ...day513, weather: 'snow', precipitation: false, seasonalTrees: false },
  'snow-plain': { ...before511, weather: 'snow', precipitation: false },
  balanced: day513,
};
const only = option('only')?.split(',');
const variants0 = water
  ? waterVariants
  : weatherMode
    ? weatherVariants
    : seasonMode
      ? seasonVariants
      : effectVariants;
const variants = only
  ? Object.fromEntries(Object.entries(variants0).filter(([name]) => only.includes(name)))
  : variants0;
type View = { centre: { x: number; y: number }; zoom: number; pitch: number; bearing: number };
/** The views (pitch: the camera's elevation): the place as the 3D view first frames it (timed), a
 * close view at five times its zoom and a far view toward the horizon. Munich's close view looks
 * at V98's buildings. */
const customViews = option('at')
  ?.split(';')
  .map((entry) => {
    const [name, numbers] = entry.split(':');
    const [x, y, zoom, pitch, bearing] = numbers!.split(',').map(Number) as number[];
    return [name!, { centre: { x: x!, y: y! }, zoom: zoom!, pitch: pitch!, bearing: bearing! }];
  });
const views = (first: View, place: string): Record<string, View> => ({
  ...defaultViews(first, place),
  ...Object.fromEntries(customViews ?? []),
});
const defaultViews = (first: View, place: string): Record<string, View> => ({
  timed: first,
  close:
    place === 'munich'
      ? { centre: { x: -150, y: 90 }, zoom: 3, pitch: 30, bearing: 45 }
      : { ...first, zoom: first.zoom * 5, pitch: 30, bearing: 30 },
  far: { ...first, zoom: first.zoom * 2, pitch: 12 },
  // TASK-511: the camera 1.6 km from the target at pitch 40, some 1,030 m up, inside each cloudy
  // preset's layer; and a low camera, 250 m out at pitch 10, under the layer.
  inside: { ...first, zoom: 1304 / 1600, pitch: 40, bearing: 30 },
  low: { ...first, zoom: 1304 / 250, pitch: 10, bearing: 30 },
  // TASK-513: the trees close up, drawn as kits (the camera within 1.2 km of its target).
  park:
    place === 'munich'
      ? { centre: { x: -480, y: 420 }, zoom: 7, pitch: 40, bearing: 20 }
      : { ...first, zoom: first.zoom * 12, pitch: 35, bearing: 30 },
});

const settle = (page: Page, n: number) =>
  page.evaluate(async (n) => {
    for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r));
  }, n);

async function setVisual(page: Page, visual: Partial<VisualSettings>) {
  await page.evaluate((v) => window.cityflows!.setVisual!(v), visual);
  await settle(page, 10);
}

const gpuTime = async (page: Page) =>
  JSON.parse(
    (await page.getByLabel('3D city view', { exact: true }).getAttribute('data-gpu-time')) ??
      '{"totalMs":0,"frames":0}',
  ) as { totalMs: number; frames: number };

/** T62's frame sampler (tests/e2e/rail-frame-timing.ts), the mean interval between animation
 * frames while the 3D view draws every frame, checked to hold one render per frame; and the mean
 * GPU time of the frames' draws (the view's timer query, `data-gpu-time`). */
async function sample(page: Page) {
  const start = (await page.evaluate(() => window.cityflows!.view3D!()))!;
  if (orbit)
    await page.evaluate((start) => {
      const api = window.cityflows!;
      window.cityflowsRenderContinuously = true;
      let i = 0;
      const turn = () => {
        if (!window.cityflowsRenderContinuously) return;
        api.setView3D!(start.centre, start.zoom, start.pitch, start.bearing + 0.1 * i++);
        requestAnimationFrame(turn);
      };
      turn();
    }, start);
  const before = await gpuTime(page);
  const { frameMs } = await railFrameTiming(page, 'cityflows:render3d', {
    frames: frames + warm,
    warm,
  });
  const after = await gpuTime(page);
  if (orbit)
    await page.evaluate(
      (v) => window.cityflows!.setView3D!(v.centre, v.zoom, v.pitch, v.bearing),
      start,
    );
  return { frameMs, gpuMs: (after.totalMs - before.totalMs) / (after.frames - before.frames) };
}

/** TASK-517 (--paired): on a machine whose CPU is loaded, the frames come at about 2.5 ms, the GPU
 * sits in a lower clock state and its time per frame wanders by half between rounds of 600 frames.
 * Here the variants take turns every `turnFrames` frames (--window, 60), `cycles` times, so
 * neighbouring turns ran at the same clocks; each variant's cost is the median over the cycles of
 * its GPU time over the base's in the same cycle. */
async function pairedSample(
  page: Page,
  list: [string, Partial<VisualSettings>][],
  cycles: number,
  turnFrames: number,
) {
  return page.evaluate(
    async ({ list, cycles, turnFrames, orbit }) => {
      const api = window.cityflows!;
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')!;
      const gpu = () =>
        JSON.parse(canvas.dataset.gpuTime ?? '{"totalMs":0,"frames":0}') as {
          totalMs: number;
          frames: number;
        };
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      window.cityflowsRenderContinuously = true;
      const start = api.view3D!()!;
      let turn = 0;
      const times: Record<string, number[]> = Object.fromEntries(list.map(([n]) => [n, []]));
      for (let c = 0; c < cycles; c++)
        for (const [name, visual] of list) {
          api.setVisual!(visual);
          for (let i = 0; i < 8; i++) {
            if (orbit)
              api.setView3D!(start.centre, start.zoom, start.pitch, start.bearing + 0.1 * turn++);
            await frame();
          }
          const before = gpu();
          for (let i = 0; i < turnFrames; i++) {
            if (orbit)
              api.setView3D!(start.centre, start.zoom, start.pitch, start.bearing + 0.1 * turn++);
            await frame();
          }
          const after = gpu();
          times[name]!.push((after.totalMs - before.totalMs) / (after.frames - before.frames));
        }
      api.setView3D!(start.centre, start.zoom, start.pitch, start.bearing);
      window.cityflowsRenderContinuously = false;
      return times;
    },
    { list, cycles, turnFrames, orbit },
  );
}

async function open(page: Page, url: string, place: string) {
  const address = new URL(url);
  address.searchParams.set('city', place);
  await page.goto(address.href, { waitUntil: 'domcontentloaded', timeout: 420_000 });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Play').click({ trial: true, timeout: 420_000 });
  for (const name of ['Hide sidebar', 'Hide inspector'])
    if (await button(name).isVisible()) await button(name).click();
  await button('3D').click();
  await page.mouse.move(0, 400);
  await page.waitForFunction(
    () =>
      document.querySelector('canvas[data-view="3d"]')?.getAttribute('data-build-ms') &&
      window.cityflows?.view3D?.(),
    undefined,
    { timeout: 420_000 },
  );
  // The canvas, not the window, at 1920 x 1080.
  const canvas = page.getByLabel('3D city view', { exact: true });
  const box = (await canvas.boundingBox())!;
  const viewport = page.viewportSize()!;
  await page.setViewportSize({
    width: viewport.width + 1920 - Math.round(box.width),
    height: viewport.height + 1080 - Math.round(box.height),
  });
  await settle(page, 10);
  const size = (await canvas.boundingBox())!;
  if (Math.round(size.width) !== 1920 || Math.round(size.height) !== 1080)
    throw new Error(`${place}: canvas ${size.width} x ${size.height}`);
  return canvas;
}

async function main() {
  mkdirSync(out, { recursive: true });
  const port = 5372;
  const url = process.env.CITYFLOWS_SHOTS_URL ?? `http://127.0.0.1:${port}/`;
  const server = process.env.CITYFLOWS_SHOTS_URL
    ? undefined
    : spawn(
        process.execPath,
        [resolve('node_modules/vite/bin/vite.js'), '--mode', 'test', '--host', '127.0.0.1'].concat([
          '--port',
          String(port),
          '--strictPort',
        ]),
        { stdio: 'ignore' },
      );
  const browser = await chromium.launch({
    args: [
      '--use-angle=d3d11',
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      '--disable-gpu-vsync',
      '--disable-frame-rate-limit',
    ],
  });
  const report: Record<string, unknown> = {};
  try {
    for (let i = 0; i < 120; i++) {
      try {
        if ((await fetch(url)).ok) break;
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1200 },
      deviceScaleFactor: 1,
      reducedMotion: 'reduce',
      // The dark map palette follows the system's colour scheme.
      colorScheme: args.includes('--dark') ? 'dark' : 'light',
    });
    for (const place of places) {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route(/^https:\/\//, (route) => route.abort());
      page.setDefaultTimeout(420_000);
      const canvas = await open(page, url, place);
      const renderer = await page.evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl2')!;
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown';
      });
      const first = (await page.evaluate(() => window.cityflows!.view3D!()))!;
      const placeViews = views(first, place);
      const look = async (name: string) => {
        const v = placeViews[name]!;
        await page.evaluate(
          (v) => window.cityflows!.setView3D!(v.centre, v.zoom, v.pitch, v.bearing),
          v,
        );
        await settle(page, 20);
      };
      const measured: Record<string, unknown> = {};
      const paired = option('paired');
      for (const timedView of paired && !shotsOnly ? timedViews : []) {
        await look(timedView);
        const list = Object.entries(variants);
        // A cycle to warm up: each variant's programs and targets.
        await pairedSample(page, list, 1, 60);
        const times = await pairedSample(
          page,
          list,
          Number(paired),
          Number(option('window') ?? 60),
        );
        const median = (values: number[]) =>
          [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
        const gpu = Object.fromEntries(
          Object.entries(times).map(([name, values]) => [
            name,
            {
              ms: Number(median(values).toFixed(4)),
              costPercent: Number(
                (median(values.map((v, i) => v / times.base![i]!)) * 100 - 100).toFixed(1),
              ),
            },
          ]),
        );
        measured[`${timedView}-paired`] = { gpu, times };
        console.info(place, timedView, 'paired', JSON.stringify(gpu));
      }
      for (const timedView of shotsOnly || paired ? [] : timedViews) {
        const times: Record<string, { frameMs: number; gpuMs: number }[]> = Object.fromEntries(
          Object.keys(variants).map((name) => [name, []]),
        );
        {
          await look(timedView);
          // A round to warm up first: each variant's programs and targets, and the GPU's clocks.
          for (const visual of Object.values(variants)) {
            await setVisual(page, visual);
            await sample(page);
          }
          for (let round = 0; round < rounds; round++)
            for (const [name, visual] of Object.entries(variants)) {
              await setVisual(page, visual);
              times[name]!.push(await sample(page));
            }
        }
        const median = (values: number[]) => {
          const sorted = [...values].sort((a, b) => a - b);
          return sorted[Math.floor(sorted.length / 2)]!;
        };
        // Each variant against the base of its own round, then the median over the rounds.
        const summary = (key: 'frameMs' | 'gpuMs') =>
          Object.fromEntries(
            Object.entries(times).map(([name, values]) => [
              name,
              values.length
                ? {
                    ms: Number(median(values.map((v) => v[key])).toFixed(4)),
                    costPercent: Number(
                      (
                        median(values.map((v, round) => v[key] / times.base![round]![key])) * 100 -
                        100
                      ).toFixed(1),
                    ),
                  }
                : null,
            ]),
          );
        const frame = summary('frameMs'),
          gpu = summary('gpuMs');
        // TASK-511: each preset's clouds and rain or snow (and its clouds alone) against the same
        // preset without them.
        const plainOf = (name: string) => `${name.replace(/-clouds$/, '')}-plain`;
        const effect = (key: 'frameMs' | 'gpuMs') =>
          Object.fromEntries(
            Object.keys(times)
              .filter((name) => name !== plainOf(name) && times[plainOf(name)]?.length)
              .map((name) => [
                name,
                Number(
                  (
                    median(
                      times[name]!.map((v, round) => v[key] / times[plainOf(name)]![round]![key]),
                    ) *
                      100 -
                    100
                  ).toFixed(1),
                ),
              ]),
          );
        measured[timedView] = {
          frame,
          gpu,
          ...(weatherMode || seasonMode
            ? { effectFrame: effect('frameMs'), effectGpu: effect('gpuMs') }
            : {}),
          times,
        };
        console.info(place, timedView, JSON.stringify(measured[timedView]));
      }
      // Pictures in each view: Low, Balanced as before the effects (main's), Balanced, and Balanced
      // with the focal blur.
      const shots: string[] = [];
      const noon = (date: string, time: string): Partial<VisualSettings> => ({
        ...day513,
        mode: 'fixed',
        date,
        time,
      });
      const shotVariants: [string, Partial<VisualSettings>][] = water
        ? [
            ['low', { ...qualityPresets.low, ...night }],
            ['before', waterVariants.base!],
            ['water', waterVariants.water!],
            ['scene', waterVariants.scene!],
          ]
        : weatherMode
          ? weatherPresets.map((weather) => [weather, { ...qualityPresets.balanced, weather }])
          : seasonMode
            ? [
                ...Object.entries(seasonDates).map(
                  ([season, date]): [string, Partial<VisualSettings>] => [
                    season,
                    { ...day513, date },
                  ],
                ),
                ['winter-before', { ...before511, date: seasonDates.winter }],
                ['autumn-before', { ...before511, date: seasonDates.autumn }],
                ['winter-snow', { ...day513, date: seasonDates.winter, weather: 'snow' }],
                [
                  'winter-snow-ground',
                  {
                    ...day513,
                    date: seasonDates.winter,
                    weather: 'snow',
                    precipitation: false,
                  },
                ],
                // Solar noon at Munich: 12:20 CET on 21 December, 13:20 CEST on 21 June.
                ['noon-winter', noon('2026-12-21', '12:20')],
                ['noon-summer', noon('2026-06-21', '13:20')],
              ]
            : [
                ['low', qualityPresets.low],
                ['before', variants.base!],
                ['balanced', { ...qualityPresets.balanced, blurStrength: 1 }],
                ['blur', { ...qualityPresets.balanced, focalBlur: true, blurStrength: 1 }],
              ];
      for (const view of args.includes('--no-shots')
        ? []
        : (shotViews ??
          customViews?.map(([name]) => name as string) ??
          (seasonMode ? ['close', 'park'] : ['timed', 'close', 'far']))) {
        await look(view);
        for (const [name, visual] of shotVariants) {
          await setVisual(page, visual);
          await settle(page, 20);
          const file = `${place}-${view}-${name}.${seasonMode ? 'jpg' : 'png'}`;
          await canvas.screenshot({
            path: join(out, file),
            animations: 'disabled',
            ...(seasonMode && { type: 'jpeg', quality: 82 }),
          });
          shots.push(file);
        }
      }
      report[place] = { renderer, measured, shots, errors };
      if (errors.length) console.error(errors.join('\n'));
      await page.close();
    }
  } finally {
    await browser.close();
    server?.kill();
  }
  writeFileSync(
    join(out, 'frames.json'),
    JSON.stringify({ rounds, frames, warm, report }, null, 2),
  );
}

await main();
