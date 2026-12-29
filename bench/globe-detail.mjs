// Prototype (not for main): what each layer of the globe prototype's near detail costs. Opens a
// place, waits for its tiles and their near detail, and writes each tile's stage times, the size
// of each layer and what failed; a picture too, where a folder is given.
//   node bench/globe-detail.mjs <out.json> <reps> <query> [pictures-dir] ["name|lon|lat[|dist|pitch|bearing]" ...]
// Without places it runs the list below. `query` is added to the page's address, for example
// "near=0&far=0&detail=1" (one tile) or "detail=4" (a view). Uses the server at GLOBE_URL
// (bench/globe-with-server.mjs sets it), else the dev server on port 5173. The exit code is 1 if a place
// did not settle, a page or its console had an error, or a tile or near detail was not there at rest.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { exitCode, isTry, listenTo, pageProblems, saysNoTile } from './globe-problems.ts';

const [out, repsText = '1', query = 'near=0&far=0&detail=1', pictures = '', ...given] =
  process.argv.slice(2);
const reps = Number(repsText);
const base = process.env.GLOBE_URL ?? 'http://localhost:5173';
if (pictures) mkdirSync(pictures, { recursive: true });

const world = [
  'Freiburg, old town|7.8522|47.9959',
  'Colmar, centre|7.3579|48.0772',
  'Village: Burkheim|7.5967|48.1009',
  'Farmland: Rhine plain|7.455|47.925',
  'Mountain valley: Lauterbrunnen|7.9089|46.5936',
  'Coast: Saint-Malo|-2.0257|48.6493',
  'Africa: Stone Town|39.1921|-6.1622',
  'Asia: Bhaktapur|85.4279|27.6722',
  'South America: Cusco|-71.9785|-13.5167',
  'North America: Manhattan, Midtown|-73.9855|40.758',
  'East Asia: Tokyo, Shinjuku|139.7005|35.6905',
  'Rail: Zurich main station|8.5392|47.3779',
  'Airport: Zurich|8.5555|47.4582',
  'River and bridges: Cologne|6.9652|50.9413',
  'Motorway junction: Frankfurter Kreuz|8.6402|50.0468',
  'Desert town: Ghardaia|3.6736|32.4909',
];
const places = (given.length ? given : world).map((text) => {
  const [name, lon, lat, dist = '1100', pitch = '36', bearing = '20'] = text.split('|');
  return { name, lon: Number(lon), lat: Number(lat), dist, pitch, bearing };
});

const browser = await chromium.launch({
  channel: 'chromium',
  args: [
    '--use-angle=d3d11',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--enable-precise-memory-info',
    // Frames as fast as they draw, so that a frame's time is its cost.
    '--disable-gpu-vsync',
    '--disable-frame-rate-limit',
  ],
});
const slug = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const results = [];
for (const place of places)
  for (let rep = 0; rep < reps; rep++) {
    const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    listenTo(page, errors);
    // Also those the console says nothing of.
    page.on('response', (response) => {
      const [status, url] = [response.status(), response.url()];
      if (status >= 400 && !isTry(url, status) && !(status === 404 && saysNoTile(url)))
        errors.push(`${status} ${url.slice(0, 200)}`);
    });
    const url = `${base}/dev/globe.html?lat=${place.lat}&lon=${place.lon}&dist=${place.dist}&pitch=${place.pitch}&bearing=${place.bearing}&${query}`;
    const row = { name: place.name, rep, url };
    const started = Date.now();
    try {
      await page.goto(url);
      await page.waitForFunction(
        () => window.globe?.idle() && window.globe.report().tiles.length > 0,
        null,
        { timeout: 300000, polling: 100 },
      );
      row.tilesMs = Date.now() - started;
      await page.waitForFunction(() => window.globe.settled(), null, {
        timeout: 600000,
        polling: 100,
      });
      row.settledMs = Date.now() - started;
      errors.push(...(await pageProblems(page)));
      // Frames with everything drawn: a turn of the camera, timed.
      await page.waitForTimeout(1500);
      row.frame = await page.evaluate(async () => {
        const g = window.globe;
        const pose = g.view.pose();
        // A frame's cost: drawn, then one pixel read back so that the GPU has finished it.
        const gl = g.view.renderer.getContext();
        const pixel = new Uint8Array(4);
        const frame = async (turn) => {
          g.view.look(pose.x, pose.z, pose.distance, pose.pitch, pose.bearing + turn);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          const start = performance.now();
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          return performance.now() - start;
        };
        // The first frames compile programs and upload buffers: not counted.
        for (let i = 0; i < 12; i++) await frame(i * 1.5);
        const times = [];
        for (let i = 0; i < 15; i++) times.push(await frame(i * 1.5));
        // What one frame draws, over all its passes.
        // Each layer's share: the frame without it.
        const without = {};
        for (const layer of g.settings.detail ? g.settings.layers : []) {
          g.tiles.show(layer, false);
          const part = [];
          for (let i = 0; i < 9; i++) part.push(await frame(i * 1.5));
          // The first two draw the shadow map anew.
          part.splice(0, 2);
          part.sort((a, b) => a - b);
          without[layer] = part[3];
          g.tiles.show(layer, true);
        }
        const info = g.view.renderer.info;
        info.autoReset = false;
        info.reset();
        g.view.look(pose.x, pose.z, pose.distance, pose.pitch, pose.bearing);
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const calls = info.render.calls,
          triangles = info.render.triangles;
        info.autoReset = true;
        times.sort((a, b) => a - b);
        const names = gl.getExtension('WEBGL_debug_renderer_info');
        return {
          gpu: names ? gl.getParameter(names.UNMASKED_RENDERER_WEBGL) : undefined,
          medianMs: times[7],
          worstMs: times[14],
          without,
          calls,
          triangles,
          geometries: info.memory.geometries,
          textures: info.memory.textures,
        };
      });
      row.report = await page.evaluate(() => {
        const r = window.globe.report();
        return {
          firstCentre: r.firstViewCentreMs,
          completeAll: r.completeAllMs,
          detailWanted: r.detailWanted,
          tiles: r.tiles
            .filter((t) => t.detailState)
            .map((t) => ({
              tile: t.tile,
              state: t.detailState,
              error: t.detailError,
              unpackMs: t.detailUnpackMs,
              doneMs: t.detailDoneMs,
              stats: t.detailStats,
            })),
        };
      });
      const cdp = await context.newCDPSession(page);
      await cdp.send('HeapProfiler.collectGarbage');
      const usage = await cdp.send('Runtime.getHeapUsage');
      row.held = { js: usage.usedSize, buffers: usage.backingStorageSize };
      if (pictures && rep === 0) {
        await page.waitForTimeout(1200);
        await page.locator('#view').screenshot({ path: `${pictures}/${slug(place.name)}.png` });
      }
    } catch (error) {
      row.failed = String(error).slice(0, 300);
    }
    row.errors = errors;
    results.push(row);
    const tiles = row.report?.tiles ?? [];
    const done = tiles.filter((t) => t.state === 'done');
    const total = done.reduce((sum, t) => sum + t.stats.totalMs, 0) / Math.max(1, done.length);
    console.log(
      `${place.name}: ${done.length}/${tiles.length} detail tiles, ${Math.round(total)} ms a tile, settled ${row.settledMs} ms, frame ${row.frame?.medianMs?.toFixed(1)} ms${
        tiles.some((t) => t.state === 'failed')
          ? `, FAILED ${tiles
              .filter((t) => t.state === 'failed')
              .map((t) => t.error)
              .join(' | ')}`
          : ''
      }${done.some((t) => t.stats.errors.length) ? `, layer errors: ${done.flatMap((t) => t.stats.errors).join(' | ')}` : ''}${errors.length ? `, page errors: ${errors.slice(0, 3).join(' | ')}` : ''}${row.failed ? `, ${row.failed}` : ''}`,
    );
    writeFileSync(out, JSON.stringify(results, null, 1));
    await context.close();
  }
await browser.close();
process.exitCode = exitCode(
  results.flatMap(({ name, failed, errors }) =>
    [...(failed ? [failed] : []), ...errors].map((problem) => `${name}: ${problem}`),
  ),
);
