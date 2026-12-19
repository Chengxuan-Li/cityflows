import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { chromium, expect, type Page } from '@playwright/test';
import type { GeneratedCityOptions } from '../src/schema';
import { button } from '../tests/e2e/helpers';
import { standardLook } from '../tests/e2e/standard-look';
import { placeCamera } from './geometry-shots';

// TASK-488: fixed-camera pictures of water in 2D and 3D, with the frame time of each 3D view.
// node --experimental-strip-types --import ./bench/register.ts bench/water-shots.ts <out-dir> <shots.json> [--gpu [--uncapped]]
// A shot: { name, city?: bundled id, generated?: GeneratedCityOptions, mode: '2d' | '3d',
// centre: [x, y], zoom, pitch?, bearing?, dark? }. Port 5296.
interface Shot {
  name: string;
  city?: string;
  generated?: GeneratedCityOptions;
  dark?: boolean;
  mode: '2d' | '3d';
  centre: [number, number];
  zoom: number;
  pitch?: number;
  bearing?: number;
}

const frames = (page: Page, count: number) =>
  page.evaluate(async (count) => {
    for (let i = 0; i < count; i++) await new Promise((r) => requestAnimationFrame(r));
  }, count);

async function timing(page: Page) {
  return page.evaluate(async () => {
    window.cityflowsRenderContinuously = true;
    const renders: number[] = [],
      times: number[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.name === 'cityflows:render3d') renders.push(entry.duration);
    });
    observer.observe({ entryTypes: ['measure'] });
    let last = performance.now();
    for (let i = 0; i < 240; i++) {
      const now = await new Promise<number>((r) => requestAnimationFrame(r));
      times.push(now - last);
      last = now;
    }
    observer.disconnect();
    window.cityflowsRenderContinuously = false;
    const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
    const sorted = [...times].sort((a, b) => a - b);
    return {
      frameMs: mean(times),
      medianFrameMs: sorted[Math.floor(sorted.length / 2)]!,
      renderMs: renders.length ? mean(renders) : NaN,
    };
  });
}

async function main() {
  const [out, list] = process.argv.slice(2);
  if (!out || !list) throw new Error('Expected <out-dir> <shots.json>');
  mkdirSync(out, { recursive: true });
  const shots = JSON.parse(readFileSync(list, 'utf8')) as Shot[];
  const server = spawn(
    process.execPath,
    [
      resolve('node_modules/vite/bin/vite.js'),
      '--mode',
      'test',
      '--host',
      'localhost',
      '--port',
      '5296',
      '--strictPort',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  let log = '';
  server.stdout.on('data', (d) => (log += String(d)));
  server.stderr.on('data', (d) => (log += String(d)));
  const browser = await chromium.launch(
    process.argv.includes('--gpu')
      ? {
          args: [
            '--use-angle=d3d11',
            '--enable-gpu',
            // Frame time past the display's 60 Hz cap.
            ...(process.argv.includes('--uncapped')
              ? ['--disable-gpu-vsync', '--disable-frame-rate-limit']
              : []),
          ],
        }
      : {},
  );
  const records: unknown[] = [];
  try {
    const until = Date.now() + 60000;
    while (true) {
      try {
        if ((await fetch('http://localhost:5296', { signal: AbortSignal.timeout(1000) })).ok) break;
      } catch {
        /* waiting for Vite */
      }
      if (Date.now() > until) throw new Error(log);
      await new Promise((r) => setTimeout(r, 250));
    }
    let page: Page | undefined,
      opened = '';
    for (const shot of shots) {
      const key = (shot.city ?? JSON.stringify(shot.generated)) + (shot.dark ? ' dark' : '');
      if (key !== opened) {
        await page?.close();
        page = await browser.newPage({
          viewport: { width: 1700, height: 1000 },
          deviceScaleFactor: 1,
          reducedMotion: 'reduce',
          colorScheme: shot.dark ? 'dark' : 'light',
          storageState: standardLook('http://localhost:5296'),
        });
        await page.route('https://**/*', (route) => route.abort());
        await page.goto(`http://localhost:5296/?city=${shot.city ?? 'grid5x5'}`, {
          timeout: 300_000,
        });
        await expect(button(page, 'Play')).toBeEnabled({ timeout: 300_000 });
        if (shot.generated)
          await page.evaluate((o) => window.cityflows!.openGenerated(o), shot.generated);
        await page.addStyleTag({
          content:
            'body * { visibility: hidden !important; } canvas.map[aria-hidden="false"], canvas.map3d { visibility: visible !important; }',
        });
        opened = key;
      }
      const canvas3d = page!.getByLabel('3D city view', { exact: true });
      const in3d = (await canvas3d.getAttribute('aria-hidden')) === 'false';
      if ((shot.mode === '3d') !== in3d) {
        await page!.addStyleTag({ content: 'body * { visibility: visible !important; }' });
        await button(page!, '3D').click();
        await page!.addStyleTag({
          content:
            'body * { visibility: hidden !important; } canvas.map[aria-hidden="false"], canvas.map3d { visibility: visible !important; }',
        });
      }
      let record: Record<string, unknown> = { ...shot };
      if (shot.mode === '3d') {
        await expect
          .poll(() => canvas3d.getAttribute('data-meshes').then(Number), { timeout: 300_000 })
          .toBeGreaterThan(0);
        await page!.evaluate(
          (s) =>
            window.cityflows!.setView3D!(
              { x: s.centre[0], y: s.centre[1] },
              s.zoom,
              s.pitch,
              s.bearing,
            ),
          shot,
        );
        await frames(page!, 20);
        const images = await page!.evaluate(() => window.cityflows!.capture3D!());
        writeFileSync(
          join(out, `${shot.name}.png`),
          Buffer.from(images[1]!.split(',')[1]!, 'base64'),
        );
        record = {
          ...record,
          ...(await timing(page!)),
          water: await canvas3d.getAttribute('data-water'),
          buildMs: await canvas3d.getAttribute('data-build-ms'),
          triangles: await canvas3d.getAttribute('data-triangles'),
          drawCalls: await canvas3d.getAttribute('data-draw-calls'),
        };
      } else {
        const placed = await placeCamera(page!, shot.centre, shot.zoom);
        await frames(page!, 20);
        await page!
          .locator('canvas.map[aria-hidden="false"]')
          .screenshot({ path: join(out, `${shot.name}.png`) });
        record = { ...record, cameraErrorPx: placed.error };
      }
      records.push(record);
      console.info(JSON.stringify(record));
    }
    writeFileSync(join(out, 'shots.json'), JSON.stringify(records, null, 1));
  } catch (error) {
    console.error(log.slice(-3000));
    throw error;
  } finally {
    await browser.close();
    server.kill();
  }
}

await main();
