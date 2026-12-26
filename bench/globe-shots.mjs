// Prototype (not for main): opens the globe prototype at each place, waits for its tiles and
// saves a picture and the page's own timings.
//   node bench/globe-shots.mjs <out-dir> <query> "name|lon|lat|dist|pitch|bearing[|region|sheet[|split]]" ...
// `region` is a preset's id (dev/globe/places.ts) and `sheet` the JSON of its rules.
// Needs the dev server on port 5173.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';

const [out, query = '', ...shots] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  channel: 'chromium',
  args: [
    '--use-angle=d3d11',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--enable-precise-memory-info',
  ],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.on('pageerror', (error) => console.log('page error:', String(error).slice(0, 300)));
page.on('console', (message) => {
  if (message.type() === 'error') console.log('console error:', message.text().slice(0, 300));
});
const results = [];
for (const shot of shots) {
  const [name, lon, lat, dist = '900', pitch = '38', bearing = '20', region, sheet, split] =
    shot.split('|');
  const slugOf = (text) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
  if (name.startsWith('far:')) {
    // The far view: MapLibre's globe at a zoom (given in the place of the distance).
    await page.goto('http://localhost:5173/dev/globe.html');
    await page.waitForFunction(() => window.globe?.globe.map.loaded(), null, { timeout: 120000 });
    await page.evaluate(
      ([lon, lat, zoom]) => window.globe.globe.map.jumpTo({ center: [lon, lat], zoom }),
      [Number(lon), Number(lat), Number(dist)],
    );
    await page.waitForTimeout(1000);
    await page.waitForFunction(() => window.globe.globe.map.areTilesLoaded(), null, {
      timeout: 120000,
      polling: 500,
    });
    await page.waitForTimeout(2500);
    await page.locator('#map').screenshot({ path: `${out}/${slugOf(name.slice(4))}.png` });
    console.log(`${name}: saved`);
    continue;
  }
  const url = `http://localhost:5173/dev/globe.html?lat=${lat}&lon=${lon}&dist=${dist}&pitch=${pitch}&bearing=${bearing}&name=${encodeURIComponent(name)}${region ? `&region=${region}` : ''}${query ? `&${query}` : ''}`;
  await page.goto(url);
  await page.waitForFunction(
    () => window.globe?.idle() && window.globe.report().tiles.length > 0,
    null,
    {
      timeout: 240000,
      polling: 250,
    },
  );
  if (sheet) {
    await page.evaluate((rules) => {
      const sheets = window.globe.sheets();
      sheets.region.sheet = rules;
      window.globe.setSheets(sheets);
    }, JSON.parse(sheet));
    await page.waitForFunction(() => window.globe.tiles.lastChange?.ms !== undefined, null, {
      timeout: 240000,
      polling: 250,
    });
    await page.waitForFunction(() => window.globe.idle(), null, { timeout: 240000, polling: 250 });
    // With `split` the picture keeps the old rules on its left half; without, only the new ones.
    if (!split)
      await page.evaluate(() => {
        window.globe.tiles.clearBefore();
        window.globe.view.redraw();
      });
  }
  await page.waitForTimeout(1500);
  // What the page holds once the garbage is collected: the JS heap and the buffers behind arrays.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage');
  await page.waitForTimeout(300);
  await cdp.send('HeapProfiler.collectGarbage');
  const held = await cdp.send('Runtime.getHeapUsage');
  await cdp.detach();
  const report = await page.evaluate(() => {
    const gl = window.globe.view.renderer.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      report: window.globe.report(),
      gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown',
      heap: performance.memory?.usedJSHeapSize,
      memory: window.globe.view.renderer.info.memory,
      triangles: window.globe.view.renderer.info.render.triangles,
    };
  });
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  await page.locator('#view').screenshot({ path: `${out}/${slug}.png` });
  results.push({ name, slug, url, held, ...report });
  const r = report.report;
  console.log(
    `${name}: first view centre ${Math.round(r.firstViewCentreMs)} ms, near ${Math.round(r.firstViewNearMs)} ms, complete ${Math.round(r.completeAllMs)} ms, ${r.tiles.length} tiles, gpu ${report.gpu}`,
  );
}
writeFileSync(`${out}/report.json`, JSON.stringify(results, null, 1));
await browser.close();
