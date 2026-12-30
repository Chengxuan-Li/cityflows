// TASK-590 (copied from a2/r2/587/probes/day-probe.mjs, with a mid-zoom pose, the worker's
// slices, the waiting cars and the page's memory): the day's car traffic in the tiled page. Per tiles root, per clock time, per pose:
// the clock paused and set, the loads settled, a picture, and (with --frames) up to 300 frames'
// times (frame cap off); the cars and the day's slices from the page's stats; the traffic files'
// bytes over the network (CDP) by phase. Adapted from a2/r2/586/probe.mjs.
//   node day-probe.mjs <page base> <out dir> <tag> <tiles root> --times 07:50,17:30 --poses city,kreuz
//     [--wait 45] [--frames] [--open 07:50]
import { chromium } from 'file:///E:/cl_github/cityflows/node_modules/playwright/index.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

/** The private memory of this browser's processes (CDP SystemInfo, then the OS), MB in all and by
 * type (renderer, GPU, browser, utility). */
let browserCdp = null;
const browserMB = async () => {
  try {
    const { processInfo } = await browserCdp.send('SystemInfo.getProcessInfo');
    const ids = processInfo.map((p) => p.id).join(',');
    const out = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Get-Process -Id ${ids} -ErrorAction SilentlyContinue | ForEach-Object { '{0} {1}' -f $_.Id, $_.PrivateMemorySize64 }`,
      ],
      { encoding: 'utf8' },
    );
    const mem = new Map(
      out
        .trim()
        .split(/\r?\n/)
        .map((l) => l.split(' ').map(Number)),
    );
    const by = {};
    let total = 0;
    for (const p of processInfo) {
      const mb = (mem.get(p.id) ?? 0) / 1e6;
      by[p.type] = Math.round((by[p.type] ?? 0) + mb);
      total += mb;
    }
    return { totalMB: Math.round(total), ...by };
  } catch (e) {
    return String(e);
  }
};
const [base, out, tag, tiles] = process.argv.slice(2);
const opt = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i < 0 ? d : process.argv[i + 1];
};
const POSES = {
  // x east, y south, metres from 8.68 E 50.11 N; px a metre, pitch, bearing.
  open: [{ x: 0, y: 0 }, 1, 55, 0],
  // Central Frankfurt round the Hauptwache, toward the Main; the Frankfurter Kreuz (A3/A5),
  // 50.0539 N 8.6097 E.
  city: [{ x: -90, y: -150 }, 1.2, 55, 20],
  kreuz: [{ x: -5030, y: 6245 }, 0.8, 50, 0],
  // Mid zoom over Frankfurt: the city and the motorway ring in one view.
  mid: [{ x: 0, y: 1500 }, 0.12, 50, 0],
};
const times = opt('times', '07:50').split(',');
const poses = opt('poses', 'city').split(',');
const wait = Number(opt('wait', 45));
const withFrames = process.argv.includes('--frames');
mkdirSync(out, { recursive: true });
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
const all = { phases: {} };
const save = () => writeFileSync(`${out}/${tag}-stats.json`, JSON.stringify(all, null, 1));
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
browserCdp = await browser.newBrowserCDPSession();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
// The traffic's files over the network, by phase.
let phase = 'open';
const cdp = await page.context().newCDPSession(page);
await cdp.send('Network.enable');
const urls = new Map();
cdp.on('Network.requestWillBeSent', (e) => urls.set(e.requestId, e.request.url));
cdp.on('Network.loadingFinished', (e) => {
  const url = urls.get(e.requestId) ?? '';
  const kind = /\/day\/\d+\.bin\.gz/.test(url)
    ? 'slices'
    : /core\.bin\.gz/.test(url)
      ? 'core'
      : null;
  if (!kind) return;
  const p = (all.phases[phase] ??= {});
  p[`${kind}MB`] = +((p[`${kind}MB`] ?? 0) + e.encodedDataLength / 1e6).toFixed(3);
  p[`${kind}Files`] = (p[`${kind}Files`] ?? 0) + 1;
});
const t0 = Date.now();
const open = opt('open', times[0]);
await page.goto(
  `${base}/${opt('html', 'index.html')}?city=a2&tiled&view=3d&tiles=${tiles}&day=${open}`,
);
await page.waitForFunction(() => !!window.cityflowsTiled, null, { timeout: 120000 });
await page.addStyleTag({
  content:
    '@keyframes t{from{opacity:.99}to{opacity:1}} #tick{position:fixed;left:0;top:0;width:1px;height:1px;animation:t .1s infinite alternate}',
});
await page.evaluate(() => {
  const d = document.createElement('div');
  d.id = 'tick';
  document.body.appendChild(d);
});
await page
  .waitForFunction(() => window.cityflowsTiled.stats().cars, null, { timeout: 120000 })
  .then(
    () => (all.carsShownMs = Date.now() - t0),
    () => (all.carsShownMs = null),
  );
const frames = () =>
  page.evaluate(
    () =>
      new Promise((done) => {
        const dts = [];
        const t0 = performance.now();
        let last = t0;
        const step = (now) => {
          dts.push(now - last);
          last = now;
          if (dts.length < 300 && now - t0 < 8000) requestAnimationFrame(step);
          else {
            dts.shift();
            const over = dts.filter((d) => d > 50).map((d) => +d.toFixed(1));
            dts.sort((a, b) => a - b);
            const q = (p) => +dts[Math.min(dts.length - 1, Math.floor(p * dts.length))].toFixed(1);
            done({ n: dts.length, median: q(0.5), p95: q(0.95), max: q(1), over50: over });
          }
        };
        requestAnimationFrame(step);
      }),
  );
const settle = async () => {
  const t0 = Date.now();
  let quiet = 0,
    last = '';
  while (Date.now() - t0 < wait * 1000) {
    await page.waitForTimeout(1000);
    const s = await page.evaluate(() => {
      const v = window.cityflowsTiled.stats().view3d;
      return v
        ? {
            busy:
              v.inFlight +
              (v.packs ? v.packs.opening + v.packs.requests.active + v.packs.requests.waiting : 0),
            key: [v.requested, v.near.shown, v.far.shown, v.geometryMB].join('|'),
          }
        : { busy: 1, key: '' };
    });
    if (s.key === last && !s.busy) quiet++;
    else quiet = 0;
    last = s.key;
    if (quiet >= 3 && Date.now() - t0 > 6000) break;
  }
};
const clock = (time) => {
  const [h, m, sec = 0] = time.split(':').map(Number);
  return h * 3600 + m * 60 + sec;
};
const stats = () =>
  page.evaluate(() => {
    const s = window.cityflowsTiled.stats();
    const v = s.view3d;
    return {
      dayTimeS: +s.dayTimeS.toFixed(1),
      cars: s.cars,
      onRoad: s.onRoad,
      drawn: s.dotsDrawn,
      puppets: s.puppets,
      departed: s.departed,
      done: s.done,
      trips: s.trips,
      day: s.day,
      core: s.core,
      warmUpMs: s.warmUpMs,
      tri: v?.triangles,
      calls: v?.calls,
      geo: v?.geometryMB,
      heapMB: s.heapMB,
      error: s.error,
    };
  });
const pause = page.getByRole('button', { name: /^pause/i }).first();
const toggle = page.getByRole('button', { name: /^(pause|play)$/i }).first();
all.paused = await pause.click({ timeout: 10000 }).then(
  () => true,
  () => false,
);
for (const time of times) {
  phase = time;
  const t = Date.now();
  await page.evaluate((s) => window.cityflowsTiled.setDayTime(s), clock(time));
  await page
    .waitForFunction(
      (at) => {
        const s = window.cityflowsTiled.stats();
        return s.cars && !s.seeking && Math.abs(s.dayTimeS - at) < 2;
      },
      clock(time),
      { timeout: 30000 },
    )
    .then(
      () => ((all.phases[time] ??= {}).carsInMs = Date.now() - t),
      () => ((all.phases[time] ??= {}).carsInMs = null),
    );
  for (const name of poses) {
    const [c, zoom, pitch, bearing] = POSES[name];
    await page.evaluate(
      ([x, y, z, p, b]) => window.cityflowsTiled.setView3D({ x, y }, z, p, b),
      [c.x, c.y, zoom, pitch, bearing],
    );
    await settle();
    await page.waitForTimeout(1500);
    const id = `${name}-${time.replaceAll(':', '')}`;
    await page.screenshot({ path: `${out}/${tag}-${id}.png`, timeout: 60000 }).catch(() => {});
    // --play S: the clock runs at S for the frames (the cars moving, slices read as it goes).
    const play = Number(opt('play', 0));
    if (play && withFrames) {
      await page.evaluate((v) => window.cityflowsTiled.setSpeed(v), play);
      await toggle.click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(500);
    }
    const fr = withFrames ? await frames() : null;
    if (play && withFrames) await toggle.click({ timeout: 5000 }).catch(() => {});
    all[id] = { frame: fr, ...(await stats()), browser: await browserMB() };
    console.log(id.padEnd(14), JSON.stringify(all[id]));
    save();
  }
}
all.errors = errors.slice(0, 20);
if (errors.length) console.log(errors.slice(0, 10).join('\n'));
console.log(JSON.stringify(all.phases));
save();
await browser.close();
