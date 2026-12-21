import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

// Tiled region test: the opening of a page headless, as the owner opens it: the time from
// navigation to the first 2D frame, the first 3D frame and the clock running (traffic moving), from
// the page's own performance marks and its clock; the JS heap of the page; and the peak working
// set of the whole browser (every process of the tree: page, workers, GPU), sampled every 2 s.
// Windows only (the process tree is read with PowerShell).
// `--hold <s>` keeps sampling that long after the marks (phase C2: the 3D tiles streaming on the
// demo tour), with the page's own 3D stats at the end.
// `--click-3d` (the app, which opens in 2D in a new browser) presses its 3D button once it is
// enabled, so its first 3D frame is measured as an opening in 3D.
// `--gpu` draws on the machine's GPU (Direct3D 11 through ANGLE) in place of SwiftShader (phase D:
// the Model style's pass is unusable in software).
// Usage: node bench/tiled-load.mjs <url> <out.json> [--3d] [--gpu] [--seconds 600] [--hold 4]
const [url, out, ...rest] = process.argv.slice(2);
if (!url || !out) throw new Error('Usage: node bench/tiled-load.mjs <url> <out.json> [--3d]');
const want3D = rest.includes('--3d');
const at = rest.indexOf('--seconds');
const limitS = at < 0 ? 600 : Number(rest[at + 1]);
const holdAt = rest.indexOf('--hold');
const holdS = holdAt < 0 ? 4 : Number(rest[holdAt + 1]);

/** The working set of the process `root` and all its descendants, MB. */
function treeMB(root) {
  const script =
    '$p = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize;' +
    '$p | ConvertTo-Json -Compress';
  const list = JSON.parse(
    execFileSync('powershell', ['-NoProfile', '-Command', script]).toString(),
  );
  const children = new Map();
  for (const p of list) {
    if (!children.has(p.ParentProcessId)) children.set(p.ParentProcessId, []);
    children.get(p.ParentProcessId).push(p);
  }
  let bytes = 0;
  const stack = list.filter((p) => p.ProcessId === root);
  while (stack.length) {
    const p = stack.pop();
    bytes += Number(p.WorkingSetSize);
    stack.push(...(children.get(p.ProcessId) ?? []));
  }
  return Math.round(bytes / 1e6);
}

const gpu = rest.includes('--gpu');
const server = await chromium.launchServer(
  gpu
    ? { channel: 'chromium', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] }
    : {},
);
const pid = server.process().pid;
const browser = await chromium.connect(server.wsEndpoint());
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
let peakMB = 0;
const samples = [];
const t0 = Date.now();
const sampler = setInterval(() => {
  try {
    const mb = treeMB(pid);
    peakMB = Math.max(peakMB, mb);
    samples.push([Math.round((Date.now() - t0) / 1000), mb]);
  } catch {
    // A sample missed while the tree changes.
  }
}, 2000);
await page.goto(url);
if (rest.includes('--click-3d'))
  void page
    .getByRole('button', { name: '3D', exact: true })
    .click({ timeout: limitS * 1000 })
    .catch(() => {});
const result = { url, want3D, gpu };
const clockText = () =>
  page
    .evaluate(() => (document.body.innerText.match(/\b\d\d:\d\d:\d\d\.\d\b/) ?? [''])[0])
    .catch(() => '');
let first = '';
while (Date.now() - t0 < limitS * 1000) {
  await page.waitForTimeout(500);
  const marks = await page
    .evaluate(() =>
      Object.fromEntries(
        performance
          .getEntriesByType('mark')
          .filter((m) => m.name.startsWith('cityflows:'))
          .map((m) => [m.name, Math.round(m.startTime)]),
      ),
    )
    .catch(() => ({}));
  result.marks = marks;
  const clock = await clockText();
  if (!first && clock) first = clock;
  if (first && clock && clock !== first && !result.movingS)
    result.movingS = +((Date.now() - t0) / 1000).toFixed(1);
  const done3D = !want3D || marks['cityflows:first-frame-3d'] !== undefined;
  if (result.movingS && done3D) break;
}
await page.waitForTimeout(holdS * 1000);
result.view3d = await page
  .evaluate(() => window.cityflowsTiled?.stats().view3d ?? null)
  .catch(() => null);
result.heapMB = await page
  .evaluate(() => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : -1))
  .catch(() => -1);
clearInterval(sampler);
result.peakMB = peakMB;
result.samples = samples;
result.errors = errors.slice(0, 5);
await page.screenshot({ path: out.replace(/\.json$/, '.png') });
writeFileSync(out, JSON.stringify(result, null, 1));
console.log(
  JSON.stringify({
    movingS: result.movingS,
    firstFrame2D: result.marks?.['cityflows:first-frame'],
    firstFrame3D: result.marks?.['cityflows:first-frame-3d'],
    opened: result.marks?.['cityflows:opened'],
    heapMB: result.heapMB,
    peakMB,
    view3d: result.view3d && {
      near: result.view3d.near,
      far: result.view3d.far,
      geometryMB: result.view3d.geometryMB,
      evicted: result.view3d.evicted,
    },
    errors: errors.length,
  }),
);
await browser.close();
await server.close();
