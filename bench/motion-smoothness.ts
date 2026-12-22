// TASK-523: motion smoothness on a large place, in the page as the app runs it. Plays the place,
// then for each speed records 15 s of animation frames, the snapshots as they arrive (the
// drawn snapshot's time), main-thread long tasks and, in 3D, the screen path of the cars in view.
// It fails when the worker leaves the page without snapshots (the 25-step tick held them 1.5 s),
// or when the cars jump back or forward (moved on at the chosen speed, a correction drawn as a
// jump). Needs a test build served (`vite build --mode test`, `vite preview`); headed, on the GPU.
//
//   node --experimental-strip-types --import ./bench/register.ts bench/motion-smoothness.ts \
//     --url http://localhost:5212/?city=luebeck-region [--views 2d,3d] [--speeds 1,5,20]
//     [--seconds 15] [--view-m 1200] [--out motion.json]
import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { chromium, type Page } from '@playwright/test';

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : fallback;
};
const url = arg('url', 'http://localhost:4173/?city=luebeck-region');
const views = arg('views', '2d,3d').split(',');
const speeds = arg('speeds', '1,5,20').split(',').map(Number);
const seconds = Number(arg('seconds', '15'));
const viewM = Number(arg('view-m', '1200'));
const out = arg('out', '');

/** Limits, per 15 s at each speed (the fixed build measured 2 to 3 gaps over 300 ms at x1 and x5
 * from the engine's parking searches, at most 12 snap-backs in 13,000 car-frames, no jumps). */
const limits = {
  snapGapP50Ms: 150,
  snapGapsOver1s: 2,
  framesOver100Ms: 3,
  snapBackShare: 0.005,
  jumpShare: 0.001,
};

interface Measure {
  label: string;
  fps: number;
  framesOver100Ms: number;
  longestFrameMs: number;
  snapshots: number;
  snapGapP50Ms: number;
  snapGapMaxMs: number;
  snapGapsOver1s: number;
  speedReached: number;
  carFrames: number;
  snapBacks: number;
  jumps: number;
  failures: string[];
}

const browser = await chromium.launch({
  headless: false,
  args: ['--use-angle=d3d11', '--enable-gpu', '--window-size=1600,1000'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));

async function until(check: () => boolean, limitS: number) {
  const end = Date.now() + limitS * 1000;
  while (Date.now() < end) {
    if (await page.evaluate(check).catch(() => false)) return true;
    await page.waitForTimeout(500);
  }
  return false;
}

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 300_000 });
const ready = await until(() => {
  const play = document.querySelector<HTMLButtonElement>('button[aria-label="Play"]');
  return !!(performance.getEntriesByName('cityflows:first-frame')[0] && play && !play.disabled);
}, 400);
if (!ready) throw new Error('The place did not open');
await page
  .getByRole('button', { name: 'Skip', exact: true })
  .click({ timeout: 2000 })
  .catch(() => {});
await installRecorder(page);
await page.getByRole('button', { name: 'Play', exact: true }).click();

const results: Measure[] = [];
for (const view of views) {
  if (view === '3d') {
    await page.getByRole('button', { name: '3D', exact: true }).click();
    if (
      !(await until(() => performance.getEntriesByName('cityflows:first-frame-3d').length > 0, 240))
    )
      throw new Error('No 3D frame');
    await page.evaluate((viewM) => {
      // Where the 3D view opened (the 2D view's centre), from viewM out at pitch 50.
      const { centre } = window.cityflows!.view3D!()!;
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')!;
      const zoom = canvas.clientHeight / (2 * Math.tan((45 * Math.PI) / 360) * viewM);
      window.cityflows!.setView3D!(centre, zoom, 50, 20);
    }, viewM);
    await page.waitForTimeout(12_000);
  }
  for (const speed of speeds) {
    await page.locator('label.speed select').first().selectOption(String(speed));
    await page.waitForTimeout(3000);
    results.push(await measure(`${view} x${speed}`, view === '3d'));
  }
}
await browser.close();

for (const r of results)
  console.log(
    `${r.label.padEnd(7)} ${r.fps} fps, ${r.snapshots} snapshots (p50 gap ${r.snapGapP50Ms} ms, ` +
      `max ${r.snapGapMaxMs} ms), x${r.speedReached} reached, ${r.snapBacks}/${r.carFrames} ` +
      `snap-backs, ${r.jumps} jumps${r.failures.length ? `  FAIL: ${r.failures.join('; ')}` : ''}`,
  );
if (errors.length) console.log(`Page errors: ${[...new Set(errors)].join(' | ')}`);
if (out) writeFileSync(out, JSON.stringify({ url, limits, results, errors }, null, 1));
const failed = errors.length > 0 || results.some((r) => r.failures.length);
console.log(failed ? 'RESULT fail' : 'RESULT pass');
process.exit(failed ? 1 : 0);

async function installRecorder(page: Page) {
  await page.evaluate(() => {
    const rec = {
      on: false,
      frames: [] as number[],
      snaps: [] as [number, number][],
      tracks: new Map<number, [number, number, number][]>(),
      ids: [] as number[],
    };
    (window as unknown as { motionRecorder: typeof rec }).motionRecorder = rec;
    let last = NaN;
    const frame = (now: number) => {
      requestAnimationFrame(frame);
      if (!rec.on) return;
      rec.frames.push(now);
      const s = window.cityflows!.drawnSnapshot?.();
      if (s && s.timeS !== last) {
        rec.snaps.push([now, s.timeS]);
        last = s.timeS;
      }
      for (const id of rec.ids) {
        const p = window.cityflows!.vehicleToScreen?.(id);
        let track = rec.tracks.get(id);
        if (!track) rec.tracks.set(id, (track = []));
        track.push(p ? [now, p.x, p.y] : [now, NaN, NaN]);
      }
    };
    requestAnimationFrame(frame);
  });
}

async function measure(label: string, in3D: boolean): Promise<Measure> {
  await page.evaluate((in3D) => {
    const rec = (window as unknown as { motionRecorder: Record<string, unknown> }).motionRecorder;
    rec.frames = [];
    rec.snaps = [];
    rec.tracks = new Map();
    const ids: number[] = [];
    if (in3D) {
      const s = window.cityflows!.drawnSnapshot!()!;
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')!;
      for (let i = 0; i < s.count && ids.length < 25; i++) {
        if (!(s.speed[i]! > 3)) continue;
        const p = window.cityflows!.vehicleToScreen!(s.id[i]!);
        if (
          p &&
          p.x > 50 &&
          p.y > 50 &&
          p.x < canvas.clientWidth - 50 &&
          p.y < canvas.clientHeight - 50
        )
          ids.push(s.id[i]!);
      }
    }
    rec.ids = ids;
    rec.on = true;
  }, in3D);
  await page.waitForTimeout(seconds * 1000);
  const raw = await page.evaluate(() => {
    const rec = (
      window as unknown as {
        motionRecorder: {
          on: boolean;
          frames: number[];
          snaps: [number, number][];
          tracks: Map<number, [number, number, number][]>;
        };
      }
    ).motionRecorder;
    rec.on = false;
    return { frames: rec.frames, snaps: rec.snaps, tracks: [...rec.tracks.values()] };
  });
  const intervals = raw.frames.slice(1).map((t, i) => t - raw.frames[i]!);
  const gaps = raw.snaps.slice(1).map(([t], i) => t - raw.snaps[i]![0]);
  const sorted = [...gaps].sort((a, b) => a - b);
  const span = raw.snaps.length > 1 ? (raw.snaps.at(-1)![0] - raw.snaps[0]![0]) / 1000 : 0;
  let carFrames = 0,
    snapBacks = 0,
    jumps = 0;
  for (const track of raw.tracks) {
    for (let i = 2; i < track.length; i++) {
      const [t0, x0, y0] = track[i - 2]!,
        [t1, x1, y1] = track[i - 1]!,
        [t2, x2, y2] = track[i]!;
      if (!Number.isFinite(x0 + x1 + x2)) continue;
      const ax = x1 - x0,
        ay = y1 - y0,
        bx = x2 - x1,
        by = y2 - y1;
      carFrames++;
      // Back: the car turns round by more than a pixel between frames.
      if (ax * bx + ay * by < 0 && Math.hypot(bx, by) > 1) snapBacks++;
      // Jump: over three times the last frame's speed, by more than 3 px.
      const va = Math.hypot(ax, ay) / (t1 - t0),
        vb = Math.hypot(bx, by) / (t2 - t1);
      if (va > 0.002 && vb > 3 * va && Math.hypot(bx, by) > 3) jumps++;
    }
  }
  const r: Measure = {
    label,
    fps: +(1000 / (intervals.reduce((a, b) => a + b, 0) / intervals.length)).toFixed(1),
    framesOver100Ms: intervals.filter((d) => d > 100).length,
    longestFrameMs: Math.round(Math.max(0, ...intervals)),
    snapshots: raw.snaps.length,
    snapGapP50Ms: Math.round(sorted[Math.floor(sorted.length / 2)] ?? Infinity),
    snapGapMaxMs: Math.round(sorted.at(-1) ?? Infinity),
    snapGapsOver1s: gaps.filter((g) => g > 1000).length,
    speedReached: span ? +((raw.snaps.at(-1)![1] - raw.snaps[0]![1]) / span).toFixed(2) : 0,
    carFrames,
    snapBacks,
    jumps,
    failures: [],
  };
  if (r.snapGapP50Ms > limits.snapGapP50Ms)
    r.failures.push(`snapshot gap p50 ${r.snapGapP50Ms} ms`);
  if (r.snapGapsOver1s > limits.snapGapsOver1s)
    r.failures.push(`${r.snapGapsOver1s} gaps over 1 s`);
  if (r.framesOver100Ms > limits.framesOver100Ms)
    r.failures.push(`${r.framesOver100Ms} frames over 100 ms`);
  if (carFrames && snapBacks / carFrames > limits.snapBackShare)
    r.failures.push(`${snapBacks} snap-backs`);
  if (carFrames && jumps / carFrames > limits.jumpShare) r.failures.push(`${jumps} jumps`);
  return r;
}
