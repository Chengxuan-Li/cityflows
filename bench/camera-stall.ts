import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { chromium, type CDPSession, type Page } from '@playwright/test';
import * as lighting from '../src/render/lighting';
import type { MapStyle, QualityPreset, VisualSettings } from '../src/render/lighting';

// The look each style sets when chosen, where the branch has one (the model city's branch).
const styleLooks = (lighting as { styleLooks?: Record<string, Partial<VisualSettings>> })
  .styleLooks;

// The camera stall (docs/findings/2026-12-11-camera-stall): once a place has loaded in 3D, the same
// camera sweep (right-drag rotations, left-drag pans and wheel zooms from the first framing down to
// street level, then `setView3D` steps from far to close) is run twice, and every interval between
// animation frames is recorded with the long animation frames' script attribution. The report
// gives each pass's worst frame and every frame over 100 ms; a first-use cost shows in pass 1 only.
// Chromium runs on the GPU (ANGLE on Direct3D 11) as in bench/visual-fx.ts.
// Usage: node --experimental-strip-types --import ./bench/register.ts bench/camera-stall.ts <out-dir>
//   [--places freiburg,luebeck,munich] [--styles standard,model] [--presets balanced,high]
//   [--passes 2] [--trace] [--profile] [--headed] [--shots [--settle 400]]
// --shots takes no sweep: it shoots the canvas in the first framing and after a jump 400 m east,
// each after `settle` frames, to compare the pictures of two builds.
// Set CITYFLOWS_URL to use a running dev server (default: starts `vite` on port 5196).

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const out = resolve(args[0] ?? '');
if (!args[0] || args[0].startsWith('--')) throw new Error('Usage: bench/camera-stall.ts <out-dir>');
const places = (option('places') ?? 'freiburg').split(',');
const styles = (option('styles') ?? 'standard').split(',') as MapStyle[];
const presets = (option('presets') ?? 'balanced').split(',') as QualityPreset[];
const passes = Number(option('passes') ?? 2);
const trace = args.includes('--trace');
const profile = args.includes('--profile');
const shots = args.includes('--shots');
const settleFrames = Number(option('settle') ?? 400);
const limitMs = 100;

const settle = (page: Page, n: number) =>
  page.evaluate(async (n) => {
    for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r));
  }, n);

async function open(page: Page, url: string, place: string) {
  const address = new URL(url);
  if (place !== 'freiburg') address.searchParams.set('city', place);
  const started = Date.now();
  await page.goto(address.href, { waitUntil: 'domcontentloaded', timeout: 600_000 });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Play').click({ trial: true, timeout: 600_000 });
  const opened = Date.now();
  await button('3D').click();
  await page.waitForFunction(
    () => document.querySelector('canvas[data-view="3d"]')?.getAttribute('data-build-ms'),
    undefined,
    { timeout: 600_000 },
  );
  await settle(page, 30);
  return { openS: (opened - started) / 1000, to3DS: (Date.now() - opened) / 1000 };
}

/** Starts recording every animation frame's interval and the long animation frames. */
const record = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      stall: { t: number[]; marks: [number, string][]; loaf: unknown[] };
    };
    w.stall = { t: [], marks: [], loaf: [] };
    const tick = (now: number) => {
      w.stall.t.push(now);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEntry & {
        blockingDuration: number;
        renderStart: number;
        styleAndLayoutStart: number;
        scripts: {
          invoker: string;
          sourceURL: string;
          sourceFunctionName: string;
          sourceCharPosition: number;
          duration: number;
          forcedStyleAndLayoutDuration: number;
        }[];
      })[])
        if (e.duration > 100)
          w.stall.loaf.push({
            start: e.startTime,
            duration: e.duration,
            renderStart: e.renderStart,
            scripts: e.scripts.map((s) => ({
              invoker: s.invoker,
              fn: s.sourceFunctionName,
              url: s.sourceURL.replace(/^.*\/src\//, 'src/').replace(/\?.*$/, ''),
              at: s.sourceCharPosition,
              ms: Math.round(s.duration),
            })),
          });
    }).observe({ type: 'long-animation-frame', buffered: false });
  });

const mark = (page: Page, label: string) =>
  page.evaluate((label) => {
    (window as unknown as { stall: { marks: [number, string][] } }).stall.marks.push([
      performance.now(),
      label,
    ]);
  }, label);

/** The sweep: at each of three distances, a rotation (right-drag), a tilt and a pan (left-drag),
 * then a wheel zoom toward street level; then `setView3D` steps from far to close across the
 * place. */
async function sweep(page: Page, first: { centre: { x: number; y: number }; zoom: number }) {
  const canvas = page.getByLabel('3D city view', { exact: true });
  const box = (await canvas.boundingBox())!;
  const cx = box.x + box.width / 2,
    cy = box.y + box.height / 2;
  const drag = async (button: 'left' | 'right', dx: number, dy: number, steps = 30) => {
    await page.mouse.move(cx, cy);
    await page.mouse.down({ button });
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(cx + (dx * i) / steps, cy + (dy * i) / steps);
      await page.waitForTimeout(16);
    }
    await page.mouse.up({ button });
  };
  await page.evaluate((v) => window.cityflows!.setView3D!(v.centre, v.zoom, 55, 0), first);
  await settle(page, 10);
  for (let level = 0; level < 4; level++) {
    await mark(page, `L${level} rotate`);
    await drag('right', 500, 0);
    await mark(page, `L${level} tilt`);
    await drag('right', 0, -150);
    await mark(page, `L${level} pan`);
    await drag('left', -300, -200);
    await drag('left', 400, 150);
    await mark(page, `L${level} zoom`);
    await page.mouse.move(cx, cy);
    for (let i = 0; i < 8; i++) {
      await page.mouse.wheel(0, -250);
      await page.waitForTimeout(40);
    }
    await settle(page, 5);
  }
  // Far to close across the place, at several centres and bearings.
  for (const [i, f] of [0.5, 1, 2, 4, 8, 16, 32].entries()) {
    for (const [j, d] of [
      [0, 0],
      [400, 0],
      [0, 400],
      [-400, -200],
    ].entries()) {
      await mark(page, `set z${f} c${j}`);
      await page.evaluate(
        ({ v, f, d, b }) =>
          window.cityflows!.setView3D!(
            { x: v.centre.x + d[0]!, y: v.centre.y + d[1]! },
            v.zoom * f,
            40,
            b,
          ),
        { v: first, f, d, b: (i * 50 + j * 90) % 360 },
      );
      await settle(page, 4);
    }
  }
  await settle(page, 10);
}

type Stall = { t: number[]; marks: [number, string][]; loaf: unknown[] };
const collect = async (page: Page, since: { links: number; waitMs: number }) => {
  const s = await page.evaluate(() => (window as unknown as { stall: Stall }).stall);
  const gl = await page.evaluate(() => {
    const c = (
      window as unknown as {
        glCounts: { links: number; waitMs: number; log: [number, string, boolean][] };
      }
    ).glCounts;
    return { links: c.links, waitMs: c.waitMs, log: c.log.slice() };
  });
  const frames = s.t.slice(1).map((t, i) => ({ at: s.t[i]!, ms: t - s.t[i]! }));
  const labelAt = (t: number) => s.marks.filter(([m]) => m <= t).at(-1)?.[1] ?? 'start';
  const slow = frames
    .filter((f) => f.ms > limitMs)
    .map((f) => ({ ms: Math.round(f.ms), at: Math.round(f.at), phase: labelAt(f.at) }));
  const worst = frames.reduce((m, f) => Math.max(m, f.ms), 0);
  return {
    frames: frames.length,
    worstMs: Math.round(worst),
    links: gl.links - since.links,
    programWaitMs: Math.round(gl.waitMs - since.waitMs),
    slow,
    loaf: s.loaf,
    // The programs linked during the sweep, with the phase: `again` for sources linked before.
    linkedDuring: gl.log
      .filter(([t]) => t >= (s.t[0] ?? Infinity))
      .map(([t, key, again]) => ({ key, again, phase: labelAt(t), at: Math.round(t) })),
  };
};

async function startTrace(cdp: CDPSession) {
  await cdp.send('Tracing.start', {
    transferMode: 'ReturnAsStream',
    traceConfig: {
      includedCategories: [
        'devtools.timeline',
        'disabled-by-default-devtools.timeline',
        'disabled-by-default-devtools.timeline.frame',
        'v8.execute',
        'disabled-by-default-v8.cpu_profiler',
        'blink.user_timing',
        'gpu',
        'gpu.angle',
        'gpu.service',
        'toplevel',
      ],
    },
  });
}
async function stopTrace(cdp: CDPSession, file: string) {
  const done = new Promise<string>((resolve) =>
    cdp.once('Tracing.tracingComplete', (e) => resolve(e.stream!)),
  );
  await cdp.send('Tracing.end');
  const stream = await done;
  const chunks: string[] = [];
  for (;;) {
    const r = await cdp.send('IO.read', { handle: stream });
    chunks.push(r.base64Encoded ? Buffer.from(r.data, 'base64').toString() : r.data);
    if (r.eof) break;
  }
  await cdp.send('IO.close', { handle: stream });
  writeFileSync(file, chunks.join(''));
}

async function main() {
  mkdirSync(out, { recursive: true });
  const port = 5196;
  const url = process.env.CITYFLOWS_URL ?? `http://127.0.0.1:${port}/`;
  const server = process.env.CITYFLOWS_URL
    ? undefined
    : spawn(
        process.execPath,
        [
          resolve('node_modules/vite/bin/vite.js'),
          '--host',
          '127.0.0.1',
          '--port',
          String(port),
        ].concat(['--strictPort']),
        { stdio: 'ignore' },
      );
  const browser = await chromium.launch({
    headless: !args.includes('--headed'),
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
  });
  const report: Record<string, unknown> = {};
  try {
    for (let i = 0; i < 240; i++) {
      try {
        if ((await fetch(url)).ok) break;
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    for (const place of places)
      for (const preset of presets)
        for (const style of styles) {
          const key = `${place}/${style}/${preset}`;
          const context = await browser.newContext({
            viewport: { width: 1600, height: 1000 },
            deviceScaleFactor: 1,
            // Still pictures for --shots; the sweeps run as the owner's browser does.
            ...(shots ? { reducedMotion: 'reduce' as const } : {}),
          });
          const page = await context.newPage();
          // Every program the page links, and the time spent waiting on the GPU process for a
          // program's or shader's status (each such call waits for its compile and link).
          await page.addInitScript(() => {
            const gl = WebGL2RenderingContext.prototype as unknown as Record<string, unknown>;
            // Each link by the program's sources (a hash) and the shader's name, so a program
            // linked again after it was released shows as the same sources linked twice.
            const counts = {
              links: 0,
              waitMs: 0,
              linked: {} as Record<string, number>,
              samples: {} as Record<string, string>,
              /** Each link: when, its key, and whether the page linked those sources before. */
              log: [] as [number, string, boolean][],
            };
            (window as unknown as { glCounts: typeof counts }).glCounts = counts;
            const sources = new WeakMap<object, string>(),
              attached = new WeakMap<object, object[]>();
            const shaderSource = gl.shaderSource as (s: object, text: string) => void;
            gl.shaderSource = function (this: unknown, shader: object, text: string) {
              sources.set(shader, text);
              return shaderSource.call(this, shader, text);
            };
            const attach = gl.attachShader as (p: object, s: object) => void;
            gl.attachShader = function (this: unknown, program: object, shader: object) {
              attached.set(program, [...(attached.get(program) ?? []), shader]);
              return attach.call(this, program, shader);
            };
            const link = gl.linkProgram as (p: object) => unknown;
            gl.linkProgram = function (this: unknown, program: object) {
              counts.links++;
              const text = (attached.get(program) ?? []).map((sh) => sources.get(sh)).join('');
              let h = 0;
              for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
              const name =
                /#define SHADER_NAME (\S+)/.exec(text)?.[1] ??
                /#define SHADER_TYPE (\S+)/.exec(text)?.[1] ??
                'unnamed';
              const key = `${name} ${(h >>> 0).toString(16)}`;
              counts.linked[key] = (counts.linked[key] ?? 0) + 1;
              counts.log.push([performance.now(), key, counts.linked[key] > 1]);
              if (counts.linked[key] === 1)
                counts.samples[key] = [...text.matchAll(/^\s*(?:#define|uniform) (\S+)/gm)]
                  .map((m) => m[1])
                  .join(' ')
                  .slice(0, 1500);
              return link.call(this, program);
            };
            for (const name of ['getProgramParameter', 'getShaderParameter', 'getProgramInfoLog']) {
              const f = gl[name] as (...a: unknown[]) => unknown;
              gl[name] = function (this: unknown, ...a: unknown[]) {
                const t = performance.now();
                const r = f.apply(this, a);
                counts.waitMs += performance.now() - t;
                return r;
              };
            }
          });
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.message));
          await page.route(/^https:\/\//, (route) => route.abort());
          page.setDefaultTimeout(600_000);
          const load = await open(page, url, place);
          const renderer = await page.evaluate(() => {
            const gl = document.createElement('canvas').getContext('webgl2')!;
            const info = gl.getExtension('WEBGL_debug_renderer_info');
            return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown';
          });
          const styleStart = Date.now();
          await page.evaluate((v) => window.cityflows!.setVisual!(v), {
            ...lighting.qualityPresets[preset],
            ...styleLooks?.[style],
            style,
            weather: 'clear' as const,
          });
          await page
            .waitForFunction(
              (style) =>
                (document.querySelector('canvas[data-view="3d"]') as HTMLCanvasElement | null)
                  ?.dataset.style === style || style === 'standard',
              style,
              { timeout: 60_000 },
            )
            .catch(() => undefined);
          await settle(page, 30);
          const styleS = (Date.now() - styleStart) / 1000;
          // A drawn style's extras (and the model city's ground cover) in the scene: the time from
          // choosing the style until they show.
          const extrasS =
            style === 'standard'
              ? undefined
              : await page
                  .waitForFunction(
                    (style) => {
                      const d = (
                        document.querySelector('canvas[data-view="3d"]') as HTMLCanvasElement | null
                      )?.dataset;
                      return d?.styleExtrasMs && (style !== 'model' || d.groundCover);
                    },
                    style,
                    { timeout: 60_000, polling: 'raf' },
                  )
                  .then(
                    () => (Date.now() - styleStart) / 1000,
                    () => undefined,
                  );
          const first = (await page.evaluate(() => window.cityflows!.view3D!()))!;
          const linked = await page.evaluate(() => {
            const c = (window as unknown as { glCounts: { links: number; waitMs: number } })
              .glCounts;
            return { links: c.links, waitMs: Math.round(c.waitMs) };
          });
          const result: Record<string, unknown> = { renderer, load, styleS, extrasS, linked };
          console.info(key, JSON.stringify({ load, styleS, extrasS, linked }));
          if (shots) {
            const canvas = page.getByLabel('3D city view', { exact: true });
            const file = (view: string) => join(out, `${key.replaceAll('/', '-')}-${view}.png`);
            await settle(page, settleFrames);
            await canvas.screenshot({ path: file('first'), animations: 'disabled' });
            await page.evaluate(
              (v) =>
                window.cityflows!.setView3D!(
                  { x: v.centre.x + 400, y: v.centre.y },
                  v.zoom * 4,
                  40,
                  60,
                ),
              first,
            );
            await settle(page, settleFrames);
            await canvas.screenshot({ path: file('jump'), animations: 'disabled' });
            result.errors = errors;
            if (errors.length) console.error(key, errors.join('\n'));
            report[key] = result;
            await context.close();
            continue;
          }
          const cdp = await context.newCDPSession(page);
          for (let pass = 1; pass <= passes; pass++) {
            if (trace && pass === 1) await startTrace(cdp);
            if (profile && pass === 1) {
              await cdp.send('Profiler.enable');
              await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
              await cdp.send('Profiler.start');
            }
            const since = await page.evaluate(() => {
              const c = (window as unknown as { glCounts: { links: number; waitMs: number } })
                .glCounts;
              return { links: c.links, waitMs: c.waitMs };
            });
            await record(page);
            const t0 = Date.now();
            await sweep(page, first);
            const r = await collect(page, since);
            if (profile && pass === 1)
              writeFileSync(
                join(out, `${key.replaceAll('/', '-')}-pass1.cpuprofile`),
                JSON.stringify((await cdp.send('Profiler.stop')).profile),
              );
            if (trace && pass === 1)
              await stopTrace(cdp, join(out, `${key.replaceAll('/', '-')}-pass1.json`));
            result[`pass${pass}`] = { ...r, sweepS: (Date.now() - t0) / 1000 };
            console.info(
              key,
              `pass ${pass}: worst ${r.worstMs} ms, ${r.slow.length} frames over ${limitMs} ms, ${r.links} links, ${r.programWaitMs} ms status waits`,
              JSON.stringify(r.slow.slice(0, 12)),
            );
          }
          result.relinked = await page.evaluate(() =>
            Object.entries(
              (window as unknown as { glCounts: { linked: Record<string, number> } }).glCounts
                .linked,
            ).filter(([, n]) => n > 1),
          );
          result.samples = await page.evaluate(
            () =>
              (window as unknown as { glCounts: { samples: Record<string, string> } }).glCounts
                .samples,
          );
          console.info(key, 'relinked', JSON.stringify(result.relinked));
          result.errors = errors;
          report[key] = result;
          await context.close();
        }
  } finally {
    await browser.close();
    server?.kill();
  }
  writeFileSync(join(out, 'stall.json'), JSON.stringify(report, null, 2));
}

await main();
