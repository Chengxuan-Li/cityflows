// TASK-591: the FRA apron across the day's seams on the tiled page. For each window (from, to):
// opens the page at `from` with the clock at x1, settles the tiles at the apron pose, then samples
// window.cityflowsTiled.airportPoses() every frame until the clock passes `to`; reports, frame to
// frame, the aircraft (by registration) and vehicles that appear, vanish or jump, and screenshots
// the apron before and after the seam. Adapted from a2/r2/586/probe.mjs.
//   node seam-probe.mjs <page base> <out dir> <tag> <tiles root> [--windows 02:59:40-03:00:15,...]
import { chromium } from 'file:///E:/cl_github/cityflows/node_modules/playwright/index.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';

const [base, out, tag, tiles] = process.argv.slice(2);
const opt = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i < 0 ? d : process.argv[i + 1];
};
const windows = opt('windows', '02:59:40-03:00:15,23:59:40-00:00:15')
  .split(',')
  .map((w) => w.split('-'));
const pose = {
  x: -7160,
  y: 8560,
  zoom: Number(opt('zoom', 2.2)),
  pitch: 55,
  bearing: Number(opt('bearing', 290)),
};
mkdirSync(out, { recursive: true });
const clock = (time) => {
  const [h, m, s = 0] = time.split(':').map(Number);
  return h * 3600 + m * 60 + s;
};
const browser = await chromium.launch({
  channel: 'chromium',
  args: [
    '--use-angle=d3d11',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--disable-gpu-vsync',
    '--disable-frame-rate-limit',
  ],
});
const results = {};
const errors = [];
for (const [from, to] of windows) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  const startS = clock(from) - 60;
  const hhmmss = (s) =>
    new Date((((s % 86400) + 86400) % 86400) * 1000).toISOString().slice(11, 19);
  await page.goto(`${base}/index.html?city=a2&tiled&view=3d&tiles=${tiles}&day=${hhmmss(startS)}`);
  await page.waitForFunction(() => !!window.cityflowsTiled?.airportPoses, null, {
    timeout: 180000,
  });
  await page.addStyleTag({
    content:
      '@keyframes t{from{opacity:.99}to{opacity:1}} #tick{position:fixed;left:0;top:0;width:1px;height:1px;animation:t .1s infinite alternate}',
  });
  await page.evaluate(() => {
    const d = document.createElement('div');
    d.id = 'tick';
    document.body.appendChild(d);
  });
  await page.evaluate(
    (p) => window.cityflowsTiled.setView3D({ x: p.x, y: p.y }, p.zoom, p.pitch, p.bearing),
    pose,
  );
  // Settle: the tiles at the pose, the airport's hour files in.
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(1000);
    const s = await page.evaluate(() => {
      const v = window.cityflowsTiled.stats().view3d;
      return v
        ? v.inFlight +
            (v.packs ? v.packs.opening + v.packs.requests.active + v.packs.requests.waiting : 0)
        : 1;
    });
    if (!s && i > 8) break;
  }
  await page.evaluate(() => window.cityflowsTiled.setSpeed?.(1));
  await page.evaluate((s) => window.cityflowsTiled.setDayTime(s), clock(from));
  await page.waitForTimeout(1500);
  await page.evaluate((s) => window.cityflowsTiled.setDayTime(s), clock(from));
  // Sample every frame until the clock passes `to` (wrapping at midnight); screenshots at -5 s and +5 s.
  // The seam: the whole hour inside the window.
  const toS = clock(to) < clock(from) ? clock(to) + 86400 : clock(to);
  const seamS = Math.round((clock(from) + toS) / 2 / 3600) * 3600;
  const seamClock = seamS % 86400;
  const unwrap = (t) => (t < clock(from) - 3600 ? t + 86400 : t);
  const frames = [];
  let shotBefore = false,
    shotAfter = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    const f = await page.evaluate(() => {
      const p = window.cityflowsTiled.airportPoses();
      return {
        t: window.cityflowsTiled.getDayTime(),
        pt: p.timeS,
        a: p.aircraft.map((q) => [
          q.reg,
          +q.x.toFixed(2),
          +q.y.toFixed(2),
          +q.heading.toFixed(4),
          q.state,
        ]),
        v: p.vehicles.map((q) => [q.id, q.kind, +q.x.toFixed(2), +q.y.toFixed(2)]),
      };
    });
    if (f.pt === null) continue;
    const t = unwrap(f.pt);
    frames.push({ ...f, u: t });
    if (!shotBefore && t >= seamS - 5) {
      shotBefore = true;
      await page.screenshot({ path: `${out}/${tag}-${from.replaceAll(':', '')}-before.png` });
    }
    if (!shotAfter && t >= seamS + 5) {
      shotAfter = true;
      await page.screenshot({ path: `${out}/${tag}-${from.replaceAll(':', '')}-after.png` });
    }
    if (t >= unwrap(clock(to))) break;
  }
  // Frame to frame.
  let maxJump = { m: 0 },
    appear = 0,
    vanish = 0,
    vAppear = 0,
    vVanish = 0,
    vMax = { m: 0 };
  const events = [];
  for (let i = 1; i < frames.length; i++) {
    const a = new Map(frames[i - 1].a.map((q) => [q[0], q])),
      b = new Map(frames[i].a.map((q) => [q[0], q]));
    for (const [r, q] of b) {
      const p = a.get(r);
      if (!p) {
        appear++;
        events.push(`${frames[i].pt.toFixed(1)} + ${r} ${q[4]}`);
        continue;
      }
      const d = Math.hypot(q[1] - p[1], q[2] - p[2]);
      if (d > maxJump.m) maxJump = { m: +d.toFixed(2), reg: r, at: frames[i].pt, state: q[4] };
    }
    for (const r of a.keys())
      if (!b.has(r)) {
        vanish++;
        events.push(`${frames[i].pt.toFixed(1)} - ${r}`);
      }
    const va = new Map(frames[i - 1].v.map((q) => [q[0], q])),
      vb = new Map(frames[i].v.map((q) => [q[0], q]));
    for (const [id, q] of vb) {
      const p = va.get(id);
      if (!p) vAppear++;
      else
        vMax =
          Math.max(vMax.m, Math.hypot(q[2] - p[2], q[3] - p[3])) > vMax.m
            ? { m: +Math.hypot(q[2] - p[2], q[3] - p[3]).toFixed(2), id, at: frames[i].pt }
            : vMax;
    }
    for (const id of va.keys()) if (!vb.has(id)) vVanish++;
  }
  // Either side of the seam: the last frame before it and the first at or after it.
  const before = [...frames].reverse().find((f) => f.u < seamS),
    after = frames.find((f) => f.u >= seamS);
  const side = (f) => f && { t: f.pt, aircraft: f.a.length, vehicles: f.v.length };
  let same = 0,
    maxSeam = 0;
  if (before && after) {
    const b = new Map(after.a.map((q) => [q[0], q]));
    for (const p of before.a) {
      const q = b.get(p[0]);
      if (!q) continue;
      const d = Math.hypot(q[1] - p[1], q[2] - p[2]);
      maxSeam = Math.max(maxSeam, d);
      if (d <= 1) same++;
    }
  }
  results[`${from}-${to}`] = {
    frames: frames.length,
    first: frames[0]?.pt,
    last: frames.at(-1)?.pt,
    seam: {
      at: seamClock,
      before: side(before),
      after: side(after),
      sameWithin1m: same,
      maxMoveM: +maxSeam.toFixed(3),
    },
    frameToFrame: {
      aircraftAppear: appear,
      aircraftVanish: vanish,
      maxAircraftStepM: maxJump,
      vehiclesAppear: vAppear,
      vehiclesVanish: vVanish,
      maxVehicleStepM: vMax,
    },
    events: events.slice(0, 40),
  };
  console.log(from, to, JSON.stringify(results[`${from}-${to}`]));
  await page.close();
}
results.errors = errors.slice(0, 20);
writeFileSync(`${out}/${tag}-seam.json`, JSON.stringify(results, null, 1));
await browser.close();
