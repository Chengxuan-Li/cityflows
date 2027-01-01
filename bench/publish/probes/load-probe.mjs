// Cold load of the tiled page over a host: time to the 3D view, to the first frame with tiles, and
// to settled (nothing in flight), with requests and bytes by kind. A new browser each pose (no cache).
//   node load-probe.mjs <base> <out json> [pose x,y,pxPerM,pitch,bearing | open] ...
import { chromium } from 'file:///E:/cl_github/cityflows/node_modules/playwright/index.mjs';
import { writeFileSync } from 'node:fs';
const [base, out, ...poses] = process.argv.slice(2);
const results = {};
for (const pose of poses) {
  const browser = await chromium.launch({
    channel: 'chromium',
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  const urls = new Map();
  const by = {};
  let n = 0,
    bytes = 0;
  const t0 = Date.now();
  let lastByte = 0;
  cdp.on('Network.requestWillBeSent', (e) => urls.set(e.requestId, e.request.url));
  cdp.on('Network.loadingFinished', (e) => {
    const u = urls.get(e.requestId) ?? '';
    const k = /\/assets\//.test(u)
      ? 'code'
      : /\/packs\//.test(u)
        ? 'packs'
        : /\/join\//.test(u)
          ? 'join'
          : /\/traffic\//.test(u)
            ? 'traffic'
            : /\/trains\//.test(u)
              ? 'trains'
              : /\/airport\//.test(u)
                ? 'airport'
                : 'other';
    const b = (by[k] ??= { n: 0, MB: 0 });
    b.n++;
    b.MB = +(b.MB + e.encodedDataLength / 1e6).toFixed(2);
    n++;
    bytes += e.encodedDataLength;
    lastByte = Date.now() - t0;
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/?city=a2&tiled&view=3d`);
  await page.waitForFunction(() => !!window.cityflowsTiled?.stats?.().view3d, null, {
    timeout: 180000,
  });
  const tView = Date.now() - t0;
  await page.addStyleTag({
    content:
      '@keyframes t{from{opacity:.99}to{opacity:1}} #tick{position:fixed;left:0;top:0;width:1px;height:1px;animation:t .1s infinite alternate}',
  });
  await page.evaluate(() => {
    const d = document.createElement('div');
    d.id = 'tick';
    document.body.appendChild(d);
  });
  if (pose !== 'open') {
    const [x, y, z, p, b] = pose.split(',').map(Number);
    await page.evaluate(
      ([x, y, z, p, b]) => window.cityflowsTiled.setView3D({ x, y }, z, p, b),
      [x, y, z, p, b],
    );
  }
  const tPose = Date.now() - t0;
  let tFirst = null,
    tSettled = null,
    idle = 0;
  while (Date.now() - t0 < 240000) {
    await page.waitForTimeout(250);
    const s = await page.evaluate(() => {
      const v = window.cityflowsTiled.stats().view3d;
      return {
        busy:
          v.inFlight +
          (v.packs ? v.packs.opening + v.packs.requests.active + v.packs.requests.waiting : 0),
        tiles: v.inScene ?? v.tiles ?? null,
        tri: v.tri ?? v.triangles ?? null,
      };
    });
    if (tFirst === null && s.tri) tFirst = Date.now() - t0;
    idle = s.busy === 0 ? idle + 1 : 0;
    if (idle >= 8) {
      tSettled = Date.now() - t0 - 2000;
      break;
    }
  }
  const mem = await page.evaluate(() =>
    performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null,
  );
  results[pose] = {
    viewReadyMs: tView,
    poseSetMs: tPose,
    firstTrianglesMs: tFirst,
    settledMs: tSettled,
    lastByteMs: lastByte,
    requests: n,
    MB: +(bytes / 1e6).toFixed(1),
    byKind: by,
    heapMB: mem,
    errors: errors.slice(0, 3),
  };
  console.log(pose, JSON.stringify(results[pose]));
  await browser.close();
}
writeFileSync(out, JSON.stringify(results, null, 1));
