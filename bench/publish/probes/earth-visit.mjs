// One visit to the globe preview, recorded request by request (Playwright's network events, which
// include the workers' requests, and a CDP Network session on the page for comparison).
// Usage: node visit.mjs <name> <port> <full|light> <query> [lat lon]
// Writes <out>/<name>/requests.json, steps.json, report-*.json and pictures.
import { chromium } from 'file:///E:/cl_github/cityflows/node_modules/playwright/index.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';

const [name, port, kind, query, wantLat, wantLon] = process.argv.slice(2);
const OUT = `E:/cl_github/cityflows-scratch/a2/t4/${name}`;
mkdirSync(OUT, { recursive: true });
const UA_TOKEN = 'cityflows-pilot-map/0.1';

const browser = await chromium.launch({
  channel: 'chromium',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const t0 = Date.now();
const now = () => (Date.now() - t0) / 1000;
let phase = 'open';
const steps = [];
const mark = (what, extra = {}) => {
  steps.push({ at: now(), what, ...extra });
  console.log(
    `${now().toFixed(1)}s ${what}`,
    Object.keys(extra).length ? JSON.stringify(extra) : '',
  );
};

// The place search, asked once, with a descriptive User-Agent.
let searches = 0;
await context.route('https://geocoding-api.open-meteo.com/**', async (route) => {
  searches++;
  const headers = { ...route.request().headers(), 'user-agent': UA_TOKEN };
  await route.continue({ headers });
});

// --- Playwright events (page and workers) ---
const rows = [];
const byReq = new Map();
let inflight = 0,
  lastActivity = Date.now();
context.on('request', (request) => {
  inflight++;
  lastActivity = Date.now();
  const row = {
    url: request.url(),
    method: request.method(),
    type: request.resourceType(),
    range: request.headers().range,
    phase,
    start: now(),
    fromWorker: !request.frame?.call ? true : false,
  };
  try {
    request.frame();
    row.fromWorker = false;
  } catch {
    row.fromWorker = true;
  }
  byReq.set(request, row);
  rows.push(row);
});
const settle = async (request, failed) => {
  inflight = Math.max(0, inflight - 1);
  lastActivity = Date.now();
  const row = byReq.get(request);
  if (!row) return;
  row.end = now();
  if (failed) row.failure = request.failure()?.errorText ?? 'failed';
  try {
    const response = await request.response();
    if (response) {
      row.status = response.status();
      row.fromSW = response.fromServiceWorker();
      const h = await response.allHeaders();
      row.contentRange = h['content-range'];
      row.contentEncoding = h['content-encoding'];
    }
  } catch {}
  try {
    const s = await request.sizes();
    row.body = s.responseBodySize;
    row.headers = s.responseHeadersSize;
    row.reqHeaders = s.requestHeadersSize;
  } catch {}
};
context.on('requestfinished', (r) => settle(r, false));
context.on('requestfailed', (r) => settle(r, true));

// --- CDP on the page target, for comparison (and cache flags) ---
const cdp = await context.newCDPSession(page);
await cdp.send('Network.enable');
const cdpRows = new Map();
cdp.on('Network.requestWillBeSent', (e) => {
  if (!cdpRows.has(e.requestId))
    cdpRows.set(e.requestId, {
      url: e.request.url,
      range: e.request.headers.Range ?? e.request.headers.range,
      phase,
      type: e.type,
    });
});
cdp.on('Network.responseReceived', (e) => {
  const r = cdpRows.get(e.requestId);
  if (r)
    Object.assign(r, {
      status: e.response.status,
      fromDiskCache: e.response.fromDiskCache,
      protocol: e.response.protocol,
    });
});
cdp.on('Network.loadingFinished', (e) => {
  const r = cdpRows.get(e.requestId);
  if (r) r.encoded = e.encodedDataLength;
});
cdp.on('Network.loadingFailed', (e) => {
  const r = cdpRows.get(e.requestId);
  if (r) r.failed = e.errorText + (e.canceled ? ' (canceled)' : '');
});

const consoleLines = [];
page.on('console', (m) => {
  if (['warning', 'error'].includes(m.type()))
    consoleLines.push({ at: now(), phase, type: m.type(), text: m.text().slice(0, 400) });
});
page.on('pageerror', (e) =>
  consoleLines.push({ at: now(), phase, type: 'pageerror', text: String(e).slice(0, 400) }),
);

const report = () =>
  page.evaluate(() => (window.earth?.report ? window.earth.report() : null)).catch(() => null);

/** Quiet: nothing in flight and nothing new for `quietMs`, and `ready` true; at most `capMs`. */
async function idle(
  label,
  { quietMs = 3000, capMs = 90_000, minMs = 0, ready = async () => true } = {},
) {
  const begin = Date.now();
  for (;;) {
    await page.waitForTimeout(500);
    const quiet =
      inflight === 0 && Date.now() - lastActivity >= quietMs && Date.now() - begin >= minMs;
    if (quiet && (await ready()))
      return mark(`${label}: idle`, { waitedS: (Date.now() - begin) / 1000 });
    if (Date.now() - begin > capMs)
      return mark(`${label}: cap reached`, { inflight, waitedS: (Date.now() - begin) / 1000 });
  }
}
const townReady = async () => {
  const r = await report();
  return !!r && r.pending === 0 && r.times?.arrived !== undefined && (r.tiles ?? 0) > 0;
};
const shot = (file) =>
  page.screenshot({ path: `${OUT}/${file}` }).catch((e) => mark('shot failed', { e: String(e) }));
const save = (file, data) => writeFileSync(`${OUT}/${file}`, JSON.stringify(data, null, 1));

// 1. The globe.
phase = 'globe';
await page.goto(`http://127.0.0.1:${port}/earth.html`);
mark('opened');
await idle('globe', { quietMs: 3000, capMs: 25_000 });
await shot('1-globe.png');

// 2. The search, once, and the flight down.
phase = 'search';
await page.fill('#words', query);
await page.press('#words', 'Enter');
mark('search submitted');
await page
  .waitForFunction(
    () =>
      window.earth?.report?.().times?.chosen !== undefined || document.body.dataset.at === 'town',
    null,
    { timeout: 30_000 },
  )
  .catch(() => mark('no flight start seen'));
phase = 'arrive';
await idle('arrival', { quietMs: 3000, capMs: 150_000, ready: townReady });
const arrived = await report();
save('report-arrived.json', arrived);
const found = await page.evaluate(() => location.hash);
mark('at', { hash: found });
await shot('2-town.png');

// 4. One rule: the walls get a colour. Then the before/after slider, once.
phase = 'rule';
if (
  !(await page
    .locator('fieldset legend', { hasText: 'Wall colours' })
    .isVisible()
    .catch(() => false))
)
  await page
    .click('.side-open', { timeout: 3000 })
    .catch((e) => mark('no rules button', { e: String(e).slice(0, 120) }));
await page.waitForTimeout(500);
const wall = page.locator('fieldset', { has: page.locator('legend', { hasText: 'Wall colours' }) });
const beforeBuilds = (await report())?.times?.builds?.length ?? 0;
await wall
  .getByRole('button', { name: /Choose a colour|Add/ })
  .first()
  .click()
  .catch((e) => mark('no wall colour button', { e: String(e).slice(0, 200) }));
const colour = wall.locator('input[type=color]').first();
await colour
  .evaluate((input) => {
    input.value = '#3a6ea5';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })
  .catch((e) => mark('no colour input', { e: String(e).slice(0, 200) }));
mark('rule changed');
await page
  .waitForFunction((n) => window.earth.report().times.builds.length > n, beforeBuilds, {
    timeout: 30_000,
  })
  .catch(() => mark('no rebuild seen'));
await idle('rebuild', { quietMs: 3000, capMs: 90_000, ready: townReady });
save('report-rebuilt.json', await report());

phase = 'slider';
const compareButton = page.locator('.side-compare');
if (await compareButton.isVisible().catch(() => false)) {
  const text = await compareButton.textContent();
  if (/^Compare/.test(text ?? '')) await compareButton.click();
  mark('compare button', { text });
}
await page
  .waitForSelector('.compare:not([hidden]) .compare-divider', { timeout: 30_000 })
  .catch(() => mark('no compare divider'));
const divider = await page
  .locator('.compare-divider')
  .boundingBox()
  .catch(() => null);
if (divider) {
  const x = divider.x + divider.width / 2,
    y = divider.y + divider.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(x - i * 30, y);
  await page.mouse.up();
  mark('slider moved', { fromX: x, toX: x - 300 });
}
await idle('slider', { quietMs: 3000, capMs: 60_000, ready: townReady });
await shot('3-rules-slider.png');
save('report-slider.json', await report());

if (kind === 'full') {
  // 5. The detailed view of the same place: the same address with scene=app (the page reloads).
  phase = 'app';
  const hash = await page.evaluate(() => location.hash);
  mark('opening scene=app', { hash });
  await Promise.all([
    page.waitForEvent('load', { timeout: 60_000 }).catch(() => mark('no reload seen')),
    page.evaluate((h) => (location.hash = h), `${hash}&scene=app`),
  ]);
  const appReady = async () => {
    const r = await report();
    return !!r?.app && r.app.shown !== undefined;
  };
  await idle('app', { quietMs: 4000, capMs: 150_000, ready: appReady });
  save('report-app.json', await report());
  await shot('4-app.png');

  // 6. One pan of about a screen.
  phase = 'pan';
  await page.mouse.move(1100, 500);
  await page.mouse.down();
  for (let i = 1; i <= 25; i++) await page.mouse.move(1100 - i * 36, 500, { steps: 1 });
  await page.mouse.up();
  mark('panned 900 px');
  await idle('pan', { quietMs: 4000, capMs: 120_000, minMs: 15_000, ready: appReady });
  save('report-pan.json', await report());
  await shot('5-app-panned.png');
}

phase = 'end';
mark('done', { searches });
await page.waitForTimeout(1000);
save('steps.json', steps);
save('requests.json', rows);
save('cdp.json', [...cdpRows.values()]);
save('console.json', consoleLines);
await browser.close();
