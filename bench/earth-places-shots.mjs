// Pictures of a place on the public preview with a place file, before it is the page's own:
//   node bench/earth-places-shots.mjs <out-dir> <label>=<place.json | none> ... [-- <view> ...]
// A view is `name:lat,lon,zoom,bearing,pitch`. Each label gives `<label>-<view>.png`; `none` is the page
// without place files. EARTH_URL is the built page (default: `vite preview --port 5227`).
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';

const [out, ...rest] = process.argv.slice(2);
const cut = rest.includes('--') ? rest.indexOf('--') : rest.length;
const sets = rest.slice(0, cut).map((text) => text.split('='));
const views = rest.slice(cut + 1).map((text) => text.split(':'));
const url = process.env.EARTH_URL ?? 'http://localhost:5227/earth.html';
/** The scripts of the place files, by the names they have in the source. */
const names = readdirSync('src/earth/places/files').map((name) => name.replace(/\.json$/, ''));
const placeFiles = new RegExp(`assets/(${names.join('|')})-[\\w-]+\\.js`);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  channel: 'chromium',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const problems = [];
/** One set of pictures, in a page of its own. */
const shoot = async ([label, file]) => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 1000 } });
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) problems.push(`${label}: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`${label}: ${error}`));
  const mine = file !== 'none';
  let served = 0;
  if (mine)
    // The build makes a script of each place file, whose one export is its text. Ours stands for all.
    await page.route(placeFiles, async (route) => {
      const script = await (await route.fetch()).text();
      const name = /export\s*\{\s*([\w$]+) as default/.exec(script)?.[1];
      served++;
      return route.fulfill({
        contentType: 'text/javascript',
        body: name
          ? `const ${name} = ${JSON.stringify(readFileSync(file, 'utf8'))}; export { ${name} as default };`
          : `export default ${JSON.stringify(readFileSync(file, 'utf8'))};`,
      });
    });
  for (const [name, at] of views) {
    await page.goto('about:blank');
    await page.goto(`${url}#at=${at}&name=Ithaca&in=US-NY${mine ? '&places=1' : ''}`);
    await page.addStyleTag({
      content: 'body > :not(:has(canvas)), .maplibregl-control-container { visibility: hidden }',
    });
    await page.waitForFunction(
      () => {
        const { map, report } = window.earth ?? {};
        const { pending, tiles } = report?.() ?? {};
        return pending === 0 && tiles > 0 && !map.isMoving() && map.areTilesLoaded();
      },
      null,
      { timeout: 50000, polling: 100 },
    );
    await page.waitForTimeout(1200);
    await page.screenshot({ path: `${out}/${label}-${name}.png` });
  }
  if (mine && !served) problems.push(`${label}: the page did not ask for a place file`);
  await page.close();
};
await Promise.all(sets.map(shoot));
await browser.close();
for (const problem of new Set(problems)) console.log(problem);
