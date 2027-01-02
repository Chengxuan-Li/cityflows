// Pictures of a place on the public preview with a place file, before it is the page's own:
//   node bench/earth-places-shots.mjs <out-dir> <label>=<place.json | none> ... [-- <view> ...]
// A view is `name:lat,lon,zoom,bearing,pitch`. Each label gives `<label>-<view>.png`; `none` is the page
// without place files. Several place files of a label are parted by commas; each stands for the page's
// own file of its name, or for the first one, and the page's others are left out. EARTH_URL is the built
// page (default: `vite preview --port 5227`), EARTH_IN the region's code, SHOT the picture's size.
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { basename } from 'node:path';

const [out, ...rest] = process.argv.slice(2);
const cut = rest.includes('--') ? rest.indexOf('--') : rest.length;
const sets = rest.slice(0, cut).map((text) => text.split('='));
const views = rest.slice(cut + 1).map((text) => text.split(':'));
const region = process.env.EARTH_IN ?? 'US-NY';
const [width, height] = (process.env.SHOT ?? '1000x1000').split('x').map(Number);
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
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) problems.push(`${label}: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`${label}: ${error}`));
  const mine = file !== 'none';
  let served = 0;
  if (mine)
    // The build makes a script of each place file, whose one export is its text.
    await page.route(placeFiles, async (route) => {
      const script = await (await route.fetch()).text();
      const own = placeFiles.exec(route.request().url())[1];
      const given = file.split(',');
      const ours =
        given.find((path) => basename(path, '.json') === own) ??
        (own === names[0] && !names.includes(basename(given[0], '.json')) ? given[0] : undefined);
      const empty = { ...JSON.parse(readFileSync(`src/earth/places/files/${own}.json`, 'utf8')) };
      const text = ours ? readFileSync(ours, 'utf8') : JSON.stringify({ ...empty, entries: [] });
      if (ours) served++;
      const name = /export\s*\{\s*([\w$]+) as default/.exec(script)?.[1];
      return route.fulfill({
        contentType: 'text/javascript',
        body: name
          ? `const ${name} = ${JSON.stringify(text)}; export { ${name} as default };`
          : `export default ${JSON.stringify(text)};`,
      });
    });
  for (const [name, at] of views) {
    await page.goto('about:blank');
    await page.goto(`${url}#at=${at}&name=Here&in=${region}${mine ? '&places=1' : ''}`);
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
