// Close-ups of FRA aircraft (gear and liveries): the page paused at 12:31, the camera on a few
// aircraft taken from airportPoses(), one shot each. Usage: node aircraft-shots.mjs <base> <out> <tag>
import { chromium } from 'file:///E:/cl_github/cityflows/node_modules/playwright/index.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
const [base, out, tag] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  channel: 'chromium',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
await page.goto(`${base}/index.html?city=a2&tiled&view=3d&day=12:30&at=12:30`);
await page.waitForFunction(() => !!window.cityflowsTiled?.stats?.().view3d, null, {
  timeout: 180000,
});
await page.addStyleTag({
  content:
    '@keyframes oT{from{opacity:.99}to{opacity:1}} #o-t{position:fixed;left:0;top:0;width:1px;height:1px;animation:oT .1s infinite alternate}',
});
await page.evaluate(() => {
  const d = document.createElement('div');
  d.id = 'o-t';
  document.body.appendChild(d);
});
await page.waitForFunction(() => window.cityflowsTiled.timeS() !== null, null, { timeout: 180000 });
await page.evaluate((s) => window.cityflowsTiled.pauseAt(s), 12.5 * 3600 + 60);
await page.evaluate(() => window.cityflowsTiled.setView3D({ x: -7160, y: 8560 }, 2.2, 55, 290));
await page.waitForTimeout(25000);
const poses = await page.evaluate(() => window.cityflowsTiled.airportPoses?.() ?? null);
const list = poses?.aircraft ?? [];
const byState = {};
for (const a of list) (byState[a.state] ??= []).push(a);
const pick = [];
const seenType = new Set();
for (const a of list) {
  if (pick.length >= 6) break;
  if (seenType.has(a.type)) continue;
  seenType.add(a.type);
  pick.push(a);
}
const rows = [];
for (const a of pick) {
  await page.evaluate(
    (a) =>
      window.cityflowsTiled.setView3D({ x: a.x, y: a.y }, 12, 80, (a.heading * 180) / Math.PI + 60),
    a,
  );
  await page.waitForTimeout(6000);
  const file = `${out}/${tag}-${a.reg}-${a.type}.png`;
  await page.screenshot({ path: file });
  rows.push({ ...a, file });
}
writeFileSync(
  `${out}/${tag}.json`,
  JSON.stringify(
    {
      states: Object.fromEntries(Object.entries(byState).map(([k, v]) => [k, v.length])),
      rows,
      errors,
    },
    null,
    1,
  ),
);
console.log(
  tag,
  list.length,
  'aircraft',
  JSON.stringify(Object.fromEntries(Object.entries(byState).map(([k, v]) => [k, v.length]))),
  'shots',
  rows.length,
  'errors',
  errors.length,
  JSON.stringify(errors.slice(0, 3)),
);
await browser.close();
