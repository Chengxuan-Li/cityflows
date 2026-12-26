// Prototype (not for main): opens the globe prototype at each place, waits for its tiles and
// saves a picture and the page's own timings.
//   node bench/globe-shots.mjs <out-dir> <query> "name|lon|lat|dist|pitch|bearing" ...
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
  const [name, lon, lat, dist = '900', pitch = '38', bearing = '20'] = shot.split('|');
  const url = `http://localhost:5173/dev/globe.html?lat=${lat}&lon=${lon}&dist=${dist}&pitch=${pitch}&bearing=${bearing}&name=${encodeURIComponent(name)}${query ? `&${query}` : ''}`;
  await page.goto(url);
  await page.waitForFunction(
    () => window.globe?.idle() && window.globe.report().tiles.length > 0,
    null,
    {
      timeout: 240000,
      polling: 250,
    },
  );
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
