import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { chromium, type Page } from '@playwright/test';
import { defaultVisual, qualityPresets, type VisualSettings } from '../src/render/lighting';
import { railFrameTiming } from '../tests/e2e/rail-frame-timing';
import { generate, generatedXml } from '../src/citygen/morphology/generate';
import type { MorphologyId } from '../src/citygen/morphology/types';
import { planLonLat } from '../src/citygen/xml';

// The model city style's frame cost (docs/decisions/2026-12-09-model-city-style.md), measured as
// bench/visual-fx.ts measures TASK-510's: 3D, canvas 1920 x 1080, Chromium on the GPU without
// vsync or a frame cap, GPU time by the view's timer query (`data-gpu-time`), every variant once a
// round, medians over the rounds against Standard at Balanced. No pictures: comparison renders of
// this style stay local.
// Usage: node --experimental-strip-types --import ./bench/register.ts bench/model-city-fx.ts <out-dir>
//   [--rounds N] [--frames N] [--places luebeck,munich] [--only a,b] [--orbit]
//   [--at x,y,zoom,pitch,bearing]
// --only times the named variants (and base); --orbit turns the camera 0.1 degree a frame while
// sampling, so the water's reflected scene draws every frame; --at times that view, not the first.
//   [--variants model,modelNight,...]
// Set CITYFLOWS_SHOTS_URL to use a running `vite --mode test` server.
// TASK-570: a place `gen-<morphology>-<seed>-<size>-<themes|plain>` is a generated town, opened as
// the Generation lab opens it, its design themes drawn (`themes`) or not (`plain`).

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
const places = (option('places') ?? 'luebeck,munich').split(',');
const only = (option('only') ?? option('variants'))?.split(',');
const orbit = args.includes('--orbit');
const at = option('at')?.split(',').map(Number);

const balanced = { ...qualityPresets.balanced, blurStrength: 1 };
const night = { mode: 'fixed', date: '2026-06-20', time: '22:30', lampMode: 'auto' } as const;
const high = { ...qualityPresets.high, blurStrength: 1 };
/** Standard and the model city at Balanced, then the model city at High without its frame effects,
 * with each and with both (High as shipped). */
const variants: Record<string, Partial<VisualSettings>> = {
  base: { ...balanced, style: 'standard' },
  // The diorama, the drawn style already shipped, for reference.
  diorama: { ...balanced, style: 'diorama' },
  model: { ...balanced, style: 'model' },
  standardHigh: { ...high, style: 'standard' },
  modelHighPlain: { ...high, style: 'model', ambientOcclusion: false, bloom: false },
  modelHighAo: { ...high, style: 'model', ambientOcclusion: true, bloom: false },
  modelHighBloom: { ...high, style: 'model', ambientOcclusion: false, bloom: true },
  modelHigh: { ...high, style: 'model' },
  // The model city's own look: high dynamic range under AgX (its style look's tone curve).
  modelAgx: { ...balanced, style: 'model', toneMapping: 'agx' },
  modelHighAgx: { ...high, style: 'model', toneMapping: 'agx' },
  // The height fog: the model city at Balanced without its haze, and in fog lying low.
  modelNoHaze: { ...balanced, style: 'model', haze: false },
  modelLowFog: { ...balanced, style: 'model', weather: 'fog', fogHeight: 40 },
  // The water (TASK-512): flat, reflective as Balanced and High have it, and with the scene.
  modelAgxFlat: { ...balanced, style: 'model', toneMapping: 'agx', water: 'flat' },
  modelAgxScene: { ...balanced, style: 'model', toneMapping: 'agx', waterScene: true },
  modelHighAgxFlat: { ...high, style: 'model', toneMapping: 'agx', water: 'flat' },
  modelHighAgxScene: { ...high, style: 'model', toneMapping: 'agx', waterScene: true },
  cartoonFlat: { ...balanced, style: 'cartoon', water: 'flat' },
  cartoon: { ...balanced, style: 'cartoon' },
  // TASK-522: each style's reflective water against its flat water (Standard's own run: base is
  // Standard's reflective water at Balanced).
  standardFlat: { ...balanced, style: 'standard', water: 'flat' },
  standardScene: { ...balanced, style: 'standard', waterScene: true },
  dioramaFlat: { ...balanced, style: 'diorama', water: 'flat' },
  dioramaScene: { ...balanced, style: 'diorama', waterScene: true },
  lowpoly: { ...balanced, style: 'lowpoly' },
  lowpolyFlat: { ...balanced, style: 'lowpoly', water: 'flat' },
  cartoonScene: { ...balanced, style: 'cartoon', waterScene: true },
  // Night (22:30 at midsummer, the lamps on): the night light and the lamp light the air scatters,
  // clear and in fog, at Balanced and High.
  modelNight: { ...balanced, style: 'model', ...night },
  modelNightFog: { ...balanced, style: 'model', ...night, weather: 'fog' },
  modelHighNight: { ...high, style: 'model', ...night },
  modelHighNightFog: { ...high, style: 'model', ...night, weather: 'fog' },
  // TASK-524: wet and snowy surfaces, each against the same weather with them off.
  standardRain: { ...balanced, style: 'standard', weather: 'rain' },
  standardRainOff: { ...balanced, style: 'standard', weather: 'rain', surfaceWeather: false },
  standardSnow: { ...balanced, style: 'standard', weather: 'snow' },
  standardSnowOff: { ...balanced, style: 'standard', weather: 'snow', surfaceWeather: false },
  standardNightRain: { ...balanced, style: 'standard', ...night, weather: 'rain' },
  standardNightRainOff: {
    ...balanced,
    style: 'standard',
    ...night,
    weather: 'rain',
    surfaceWeather: false,
  },
  modelRain: { ...balanced, style: 'model', weather: 'rain' },
  modelRainOff: { ...balanced, style: 'model', weather: 'rain', surfaceWeather: false },
  modelSnow: { ...balanced, style: 'model', weather: 'snow' },
  modelSnowOff: { ...balanced, style: 'model', weather: 'snow', surfaceWeather: false },
  modelNightRain: { ...balanced, style: 'model', ...night, weather: 'rain' },
  modelNightRainOff: {
    ...balanced,
    style: 'model',
    ...night,
    weather: 'rain',
    surfaceWeather: false,
  },
  modelHighRain: { ...high, style: 'model', weather: 'rain' },
  modelHighRainOff: { ...high, style: 'model', weather: 'rain', surfaceWeather: false },
  // TASK-521: floodlit churches at night, each against the same night with them off.
  standardNight: { ...balanced, style: 'standard', ...night },
  standardNightChurchOff: { ...balanced, style: 'standard', ...night, churchLights: false },
  modelNightChurchOff: { ...balanced, style: 'model', ...night, churchLights: false },
  modelHighNightChurchOff: { ...high, style: 'model', ...night, churchLights: false },
  // The cloud layer (on from Balanced), against the same weather without it; `base` and `model`
  // have the clear day's few clouds.
  standardNoClouds: { ...balanced, style: 'standard', clouds: false },
  modelNoClouds: { ...balanced, style: 'model', clouds: false },
  standardCloudy: { ...balanced, style: 'standard', weather: 'partlyCloudy', clouds: false },
  standardCloudyClouds: { ...balanced, style: 'standard', weather: 'partlyCloudy', clouds: true },
  standardRainClouds: { ...balanced, style: 'standard', weather: 'rain', clouds: true },
  modelCloudy: { ...balanced, style: 'model', weather: 'partlyCloudy', clouds: false },
  modelCloudyClouds: { ...balanced, style: 'model', weather: 'partlyCloudy', clouds: true },
  modelRainClouds: { ...balanced, style: 'model', weather: 'rain', clouds: true },
};
// The day variants keep the clock's light; the night ones set their own.
// Each variant is set in full, from the defaults, so nothing one sets (the water's reflected scene,
// fog, the night clock) carries over into the variants timed after it.
for (const [name, visual] of Object.entries(variants))
  variants[name] = {
    ...defaultVisual,
    ...(name.includes('Night') ? {} : { mode: 'day' }),
    ...visual,
  };
if (only)
  for (const name of Object.keys(variants))
    if (name !== 'base' && !only.includes(name)) delete variants[name];
const settle = (page: Page, n: number) =>
  page.evaluate(async (n) => {
    for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r));
  }, n);

/** Draws every frame for `ms`, and on into the sample. A change that stalls the view (a style's programs and extras)
 * empties the GPU's queue; for about half a second after it, the draws run ahead into the command
 * buffer at the main thread's pace, before the GPU's own pace holds them back. Timed in that
 * time, the first variant after a change of style showed its CPU time, not its frame. */
const hold = (page: Page, ms: number) =>
  page.evaluate(async (ms) => {
    window.cityflowsRenderContinuously = true;
    const start = performance.now();
    while (performance.now() - start < ms) await new Promise((r) => requestAnimationFrame(r));
  }, ms);

async function setVisual(page: Page, visual: Partial<VisualSettings>) {
  await page.evaluate((v) => window.cityflows!.setVisual!(v), visual);
  await settle(page, 10);
  await hold(page, 1500);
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

/** TASK-570: a generated town's OSM XML and box (`gen-<morphology>-<seed>-<size>-<themes|plain>`). */
function generatedPlace(place: string) {
  const match = /^gen-(.+)-(\d+)-(\d+)-(themes|plain)$/.exec(place);
  if (!match) return undefined;
  const plan = generate({
    morphology: match[1] as MorphologyId,
    seed: Number(match[2]),
    styleSeed: Number(match[2]),
    sizeM: Number(match[3]),
  });
  const half = plan.options.sizeM / 2;
  const sw = planLonLat(plan.country, { x: -half, y: -half });
  const ne = planLonLat(plan.country, { x: half, y: half });
  return {
    xml: generatedXml(plan),
    bbox: [sw.lon, sw.lat, ne.lon, ne.lat] as [number, number, number, number],
    themes: match[4] === 'themes',
  };
}

async function open(page: Page, url: string, place: string) {
  const address = new URL(url);
  const generated = generatedPlace(place);
  address.searchParams.set('city', generated ? 'grid5x5' : place);
  await page.goto(address.href, { waitUntil: 'domcontentloaded', timeout: 420_000 });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Play').click({ trial: true, timeout: 420_000 });
  if (generated) {
    await page.evaluate(
      (g) => window.cityflows!.openOsm(g.xml, g.bbox, 'Generated', g.themes),
      generated,
    );
    await button('Play').click({ trial: true, timeout: 420_000 });
  }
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
  const port = 5373;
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
      await open(page, url, place);
      const renderer = await page.evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl2')!;
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown';
      });
      if (at)
        await page.evaluate(
          ([x, y, zoom, pitch, bearing]) =>
            window.cityflows!.setView3D!({ x: x!, y: y! }, zoom!, pitch!, bearing!),
          at,
        );
      const first = (await page.evaluate(() => window.cityflows!.view3D!()))!;
      const times: Record<string, { frameMs: number; gpuMs: number }[]> = Object.fromEntries(
        Object.keys(variants).map((name) => [name, []]),
      );
      {
        // The place as the 3D view first frames it (the whole city). A round to warm up first: each variant's programs and targets, and the GPU's clocks.
        for (const visual of Object.values(variants)) {
          await setVisual(page, visual);
          await sample(page);
        }
        // Every other round runs the variants backwards. In a fixed order a variant timed right
        // after its twin (rain with the wet surfaces, then without) read up to 25% cheaper in GPU
        // and frame time whichever it was: the GPU's clocks and the machine's load drift within a
        // round. Alternating cancels that over an even number of rounds.
        for (let round = 0; round < rounds; round++) {
          const order = Object.entries(variants);
          if (round % 2) order.reverse();
          for (const [name, visual] of order) {
            await setVisual(page, visual);
            times[name]!.push(await sample(page));
          }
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
      report[place] = { renderer, first, frame, gpu, times, errors };
      console.info(place, JSON.stringify({ frame, gpu }));
      if (errors.length) console.error(errors.join('\n'));
      await page.close();
    }
  } finally {
    await browser.close();
    server?.kill();
  }
  writeFileSync(
    join(out, 'model-city-frames.json'),
    JSON.stringify({ rounds, frames, warm, report }, null, 2),
  );
}

await main();
