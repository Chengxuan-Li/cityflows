import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { chromium, type Page } from '@playwright/test';
import { boxRing, readAreas, readProject } from './load';

// TASK-580: the Ithaca project before and after the LiDAR in the app's 3D view (Model city style,
// High quality): a screenshot of each area from the same camera, and the frame time with the
// LiDAR's trees against without, A/B/A/B.
//   node --experimental-strip-types --import ./bench/register.ts bench/lidar/look.ts [--port <n>]
// Opens both projects through the app's Open input. Writes lidar-data/look/<area>-<before|after>
// -<overview|close>.jpg and lidar-data/look/frames.json. The images are of Ithaca: they stay in
// lidar-data/.

const before = 'lidar-data/ithaca/ithaca.cityflows.json';
const after = 'lidar-data/ithaca/ithaca-lidar.cityflows.json';
const out = 'lidar-data/look';
const portAt = process.argv.indexOf('--port');
const port = portAt < 0 ? 5417 : Number(process.argv[portAt + 1]);

const city = readProject(after).city;
const views = readAreas().map((area) => {
  const ring = boxRing(city, area.box).slice(0, -1);
  return {
    area: area.name,
    centre: {
      x: ring.reduce((s, p) => s + p.x, 0) / ring.length,
      y: ring.reduce((s, p) => s + p.y, 0) / ring.length,
    },
  };
});
// zoom (pixels a metre), pitch, bearing.
const cameras = { overview: [3.4, 50, 20], close: [9, 55, 20] } as const;

async function openProject(page: Page, file: string) {
  await page.getByLabel('Open project').setInputFiles({
    name: file.split('/').at(-1)!,
    mimeType: 'application/json',
    buffer: readFileSync(file),
  });
  await page.waitForFunction(
    (lidar) => {
      try {
        return !!window.cityflows?.city?.()?.context?.surveyedTrees === lidar;
      } catch {
        return false;
      }
    },
    file === after,
    { timeout: 180_000 },
  );
  await page.getByRole('button', { name: 'Play', exact: true }).isEnabled();
}

const framesOf = async (page: Page) =>
  Number(await page.getByLabel('3D city view', { exact: true }).getAttribute('data-frames'));

async function setView(page: Page, centre: { x: number; y: number }, camera: readonly number[]) {
  const [zoom, pitch, bearing] = camera;
  const frames = await framesOf(page);
  await page.evaluate(([c, z, p, b]) => window.cityflows!.setView3D!(c, z, p, b), [
    centre,
    zoom,
    pitch,
    bearing,
  ] as const);
  // The view draws on demand: one frame for the move, then more while the trees are placed in
  // steps. Wait for the first, then for them to stop.
  await page.waitForFunction(
    (n) =>
      Number(document.querySelector('[aria-label="3D city view"]')?.getAttribute('data-frames')) >
      n,
    frames,
  );
  for (let last = -1, now = await framesOf(page); now !== last; now = await framesOf(page)) {
    last = now;
    await page.waitForTimeout(3000);
  }
}

async function timing(page: Page) {
  return page.evaluate(async () => {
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
    let last = 0;
    for (let i = 0; i < 210; i++) {
      const now = await new Promise<number>((done) => requestAnimationFrame(done));
      capturing = i >= 30;
      if (capturing && last) frames.push(now - last);
      last = now;
    }
    observer.disconnect();
    window.cityflowsRenderContinuously = false;
    const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
    const sorted = renders.toSorted((a, b) => a - b);
    return {
      frameMs: +mean(frames).toFixed(2),
      renderMs: +mean(renders).toFixed(2),
      renderP90Ms: +(sorted[Math.floor(0.9 * (sorted.length - 1))] ?? NaN).toFixed(2),
      drawn: renders.length,
    };
  });
}

async function main() {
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
  // The GPU, not SwiftShader: the frame time is the machine's.
  const browser = await chromium.launch({
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
  });
  const report: Record<string, unknown>[] = [];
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
    // A fresh page for each project: a second 36 MB open in one page stalled.
    const fresh = async () => {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        reducedMotion: 'reduce',
        // A new viewer starts in the Model city style; the quality preset is High.
        storageState: {
          cookies: [],
          origins: [
            {
              origin: new URL(url).origin,
              localStorage: [{ name: 'cityflows.quality', value: 'high' }],
            },
          ],
        },
      });
      page.setDefaultTimeout(180_000);
      await page.route(/^https:\/\//, (route) => route.abort());
      await page.goto(`${url}?city=grid5x5`);
      await page.waitForFunction(() => {
        try {
          return !!window.cityflows?.city?.();
        } catch {
          return false;
        }
      });
      return page;
    };
    let gpu = '';
    for (const round of [1, 2])
      for (const [label, file] of [
        ['before', before],
        ['after', after],
      ] as const) {
        const page = await fresh();
        gpu ||= await page.evaluate(() => {
          const gl = document.createElement('canvas').getContext('webgl2');
          const debug = gl?.getExtension('WEBGL_debug_renderer_info');
          return debug ? String(gl!.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : 'unavailable';
        });
        await openProject(page, file);
        await page.waitForTimeout(2000);
        if (!(await page.evaluate(() => !!window.cityflows?.view3D?.()))) {
          await page.getByRole('button', { name: '3D', exact: true }).click();
          await page.waitForFunction(() => !!window.cityflows?.view3D?.());
        }
        for (const view of views) {
          for (const [name, camera] of Object.entries(cameras)) {
            await setView(page, view.centre, camera);
            if (round === 1)
              await page.getByLabel('3D city view', { exact: true }).screenshot({
                path: join(out, `${view.area}-${label}-${name}.jpg`),
                type: 'jpeg',
                quality: 85,
              });
            const t = await timing(page);
            report.push({ round, project: label, area: view.area, view: name, ...t });
            console.info(round, label, view.area, name, JSON.stringify(t));
          }
        }
        await page.close();
      }
    const mean = (rows: Record<string, unknown>[], key: string) =>
      rows.reduce((s, r) => s + (r[key] as number), 0) / rows.length;
    const summary = views.flatMap((view) =>
      Object.keys(cameras).map((name) => {
        const rows = (label: string) =>
          report.filter((r) => r.area === view.area && r.view === name && r.project === label);
        const b = mean(rows('before'), 'renderMs'),
          a = mean(rows('after'), 'renderMs');
        return {
          area: view.area,
          view: name,
          frameMs: {
            before: +mean(rows('before'), 'frameMs').toFixed(2),
            after: +mean(rows('after'), 'frameMs').toFixed(2),
          },
          renderMs: { before: +b.toFixed(2), after: +a.toFixed(2) },
          renderChange: `${(((a - b) / b) * 100).toFixed(1)}%`,
        };
      }),
    );
    writeFileSync(join(out, 'frames.json'), JSON.stringify({ gpu, summary, report }, null, 1));
    console.info(JSON.stringify(summary, null, 1));
  } finally {
    await browser.close();
    server.kill();
  }
}

await main();
