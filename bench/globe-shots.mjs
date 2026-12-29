// Prototype (not for main): opens the globe prototype at each place, waits for its tiles and
// their near detail, and saves a picture and the page's own timings.
//   node bench/globe-shots.mjs <out-dir> <query> "name|lon|lat|dist|pitch|bearing[|region|sheet[|split]]" ...
// `region` is a preset's id (dev/globe/places.ts) and `sheet` the JSON of its rules.
// Pictures of this worktree: run it through bench/globe-with-server.mjs. By itself it uses the server
// at GLOBE_URL, else the dev server on port 5173. GLOBE_SHOT_PREFIX, for example `before-`, is put
// before every file name.
// The exit code is 1 if the page or its console had an error, or a tile or a near detail is not there when
// the picture is taken. A near detail that the memory budget has no room for is only noted.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { exitCode, listenTo, pageProblems, saidAtOnce } from './globe-problems.ts';

const [out, query = '', ...shots] = process.argv.slice(2);
const base = process.env.GLOBE_URL ?? 'http://localhost:5173';
const prefix = process.env.GLOBE_SHOT_PREFIX ?? '';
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
const problems = [];
listenTo(page, saidAtOnce(problems));
/** Waits until the near detail is in as well, or has failed. */
const settled = () =>
  page.waitForFunction(() => window.globe.settled(), null, { timeout: 240000, polling: 250 });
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
    // The hand-over is held off: close to the ground the page would go on into the 3D view.
    await page.goto(`${base}/dev/globe.html?handover=0`);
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
    await page.locator('#map').screenshot({ path: `${out}/${prefix}${slugOf(name.slice(4))}.png` });
    console.log(`${name}: saved`);
    continue;
  }
  const url = `${base}/dev/globe.html?lat=${lat}&lon=${lon}&dist=${dist}&pitch=${pitch}&bearing=${bearing}&name=${encodeURIComponent(name)}${region ? `&region=${region}` : ''}${query ? `&${query}` : ''}`;
  await page.goto(url);
  await page.waitForFunction(
    () => window.globe?.idle() && window.globe.report().tiles.length > 0,
    null,
    {
      timeout: 240000,
      polling: 250,
    },
  );
  await settled();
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
    await settled();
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
  problems.push(...(await pageProblems(page)).map((problem) => `${name}: ${problem}`));
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  await page.locator('#view').screenshot({ path: `${out}/${prefix}${slug}.png` });
  results.push({ name, slug, url, held, ...report });
  const r = report.report;
  console.log(
    `${name}: first view centre ${Math.round(r.firstViewCentreMs)} ms, near ${Math.round(r.firstViewNearMs)} ms, complete ${Math.round(r.completeAllMs)} ms, ${r.tiles.length} tiles, gpu ${report.gpu}`,
  );
}
writeFileSync(`${out}/${prefix}report.json`, JSON.stringify(results, null, 1));
await browser.close();
process.exitCode = exitCode(problems);
