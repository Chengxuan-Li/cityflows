// Prototype (not for main): timings of the globe prototype. Each run opens a fresh browser
// context (empty tile cache and HTTP cache), loads a place, loads it again from the tile cache,
// and for whole views changes the rules and moves the camera.
//   node bench/globe-measure.mjs <out.json> <reps> <tiles|views|all|again> [query]
// `again` skips the rule changes and enters each place a third time, with the workers running.
// Uses the server at GLOBE_URL (bench/globe-with-server.mjs sets it), else the dev server on port 5173.
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const [out, repsText = '3', which = 'all', query = ''] = process.argv.slice(2);
const reps = Number(repsText);
const base = process.env.GLOBE_URL ?? 'http://localhost:5173';

const n = 2 ** 14;
const centreOf = (x, y) => ({
  lon: ((x + 0.5) / n) * 360 - 180,
  lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI,
});
const tiles = [
  ['Freiburg old town', 8549, 5695],
  ['Stone Town', 9975, 8472],
  ['Bhaktapur', 12079, 6880],
  ['Burkheim, village', 8537, 5688],
  ['Freiburg edge', 8548, 5693],
  ['Lauterbrunnen north', 8551, 5788],
  ['Lauterbrunnen east', 8552, 5790],
  ['Freiburg hills', 8551, 5693],
  ['Farmland, no buildings', 8531, 5700],
].map(([name, x, y]) => ({ name, kind: 'tile', ...centreOf(x, y), query: 'near=0&far=0' }));
const views = [
  ['Freiburg', 7.8522, 47.9959],
  ['Burkheim', 7.5967, 48.1009],
  ['Lauterbrunnen', 7.9089, 46.5936],
  ['Stone Town', 39.1921, -6.1622],
].map(([name, lon, lat]) => ({ name, kind: 'view', lon, lat, query: '' }));
const scenarios = which === 'tiles' ? tiles : which === 'views' ? views : [...tiles, ...views];

const browser = await chromium.launch({
  channel: 'chromium',
  args: [
    '--use-angle=d3d11',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--enable-precise-memory-info',
  ],
});

const idle = (page) =>
  page.waitForFunction(() => window.globe?.idle() && window.globe.report().tiles.length > 0, null, {
    timeout: 300000,
    polling: 50,
  });

const cpuOf = (s) =>
  (s.decodeMs ?? 0) +
  (s.assembleMs ?? 0) +
  (s.terrainMs ?? 0) +
  (s.buildMs ?? 0) +
  (s.groundMs ?? 0) +
  (s.roadsMs ?? 0) +
  (s.treesMs ?? 0);

const read = (page) =>
  page.evaluate(() => {
    const r = window.globe.report();
    const stats = r.tiles.map((t) => t.stats).filter(Boolean);
    const sum = (key) => stats.reduce((total, s) => total + (s[key] ?? 0), 0);
    return {
      epochMs: r.epochMs,
      firstCentre: r.firstViewCentreMs,
      firstNear: r.firstViewNearMs,
      completeNear: r.completeNearMs,
      completeAll: r.completeAllMs,
      // Those that are stored: coarser ones never are.
      tiles: r.tiles.filter((t) => t.tile.startsWith('14/')).length,
      hits: stats.filter((s) => s.cache === 'hit').length,
      failed: r.tiles.filter((t) => t.state === 'failed').length,
      buildings: sum('buildings'),
      triangles: sum('triangles'),
      bytes: sum('bytes'),
      trees: sum('trees'),
      stats,
      requests: window.globe.tiles.fetcher.requests,
      fetched: window.globe.tiles.fetcher.bytes,
      lastChange: r.lastChange,
    };
  });

const held = async (page) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage');
  await page.waitForTimeout(300);
  await cdp.send('HeapProfiler.collectGarbage');
  const usage = await cdp.send('Runtime.getHeapUsage');
  await cdp.detach();
  return { js: usage.usedSize, buffers: usage.backingStorageSize };
};

/** Waits until the workers have stored what they built. */
const stored = async (page, count) => {
  if (query.includes('cache=0')) return { tiles: 0, bytes: 0 };
  for (let i = 0; i < 400; i++) {
    const stats = await page.evaluate(() => window.globe.tiles.cache('stats'));
    if (stats.tiles >= count) return stats;
    await page.waitForTimeout(100);
  }
  return page.evaluate(() => window.globe.tiles.cache('stats'));
};

const changed = async (page, edit) => {
  await page.evaluate(edit);
  await page.waitForFunction(() => window.globe.tiles.lastChange?.ms !== undefined, null, {
    timeout: 300000,
    polling: 50,
  });
  await idle(page);
  return (await read(page)).lastChange;
};

const results = [];
for (const scenario of scenarios) {
  for (let rep = 0; rep < reps; rep++) {
    const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => console.log('page error:', String(error).slice(0, 300)));
    const url = `${base}/dev/globe.html?lat=${scenario.lat}&lon=${scenario.lon}&dist=1400&pitch=32${
      scenario.query ? `&${scenario.query}` : ''
    }${query ? `&${query}` : ''}`;
    const row = { name: scenario.name, kind: scenario.kind, rep, url };

    await page.goto(url);
    await idle(page);
    row.cold = await read(page);
    row.cold.worstCpu = Math.max(0, ...row.cold.stats.map(cpuOf));
    row.cache = await stored(page, row.cold.tiles);
    row.held = await held(page);

    await page.reload();
    await idle(page);
    row.warm = await read(page);
    if (which === 'again') {
      // The same place once more in the same page: the cache again, without starting workers.
      await page.evaluate(
        ([lon, lat]) => window.globe.enter(lon, lat),
        [scenario.lon, scenario.lat],
      );
      await page.waitForTimeout(50);
      await idle(page);
      row.again = await read(page);
      delete row.again.stats;
    }

    if (scenario.kind === 'view' && which !== 'again') {
      // A world rule: every tile is built again.
      row.world = await changed(page, () => {
        const sheets = window.globe.sheets();
        sheets.world['height.default'] = 13;
        window.globe.setSheets(sheets);
      });
      // A region rule on a 2 km square: only the tiles it touches.
      row.region = await changed(page, () => {
        const sheets = window.globe.sheets();
        const { lon, lat } = window.globe.centreLonLat();
        const dLat = 1000 / 111320,
          dLon = dLat / Math.cos((lat * Math.PI) / 180);
        sheets.region = {
          name: 'square',
          polygon: [
            [lon - dLon, lat - dLat],
            [lon + dLon, lat - dLat],
            [lon + dLon, lat + dLat],
            [lon - dLon, lat + dLat],
          ],
          sheet: { 'roof.shape': { hipped: 1 } },
        };
        window.globe.setSheets(sheets);
      });
      // Back to the rules the page opened with: those tiles are in the cache.
      row.back = await changed(page, () => {
        const sheets = window.globe.sheets();
        sheets.world['height.default'] = 10;
        delete sheets.region;
        window.globe.setSheets(sheets);
      });
      // One tile to the east: a column of new tiles, and three plain ones built again in full.
      const before = await read(page);
      const start = Date.now();
      await page.evaluate(() => {
        const g = window.globe;
        const pose = g.view.pose();
        g.view.look(pose.x + 1640, pose.z, 1400, 32, 20);
      });
      await page.waitForTimeout(100);
      await idle(page);
      const after = await read(page);
      row.move = {
        ms: Date.now() - start,
        tiles: after.tiles,
        requests: after.requests - before.requests,
      };
      row.heldEnd = await held(page);
    }
    delete row.cold.stats;
    delete row.warm.stats;
    results.push(row);
    const f = (ms) => (ms === undefined ? '-' : Math.round(ms));
    console.log(
      `${scenario.name} #${rep}: cold first ${f(row.cold.firstCentre)} near ${f(row.cold.firstNear)} complete ${f(row.cold.completeAll)} (page ${f(row.cold.epochMs)}) | cached first ${f(row.warm.firstCentre)} complete ${f(row.warm.completeAll)} hits ${row.warm.hits}/${row.warm.tiles} | ${row.cold.buildings} buildings, worst tile cpu ${f(row.cold.worstCpu)}` +
        (row.again
          ? ` | again first ${f(row.again.firstCentre)} complete ${f(row.again.completeAll)}`
          : '') +
        (row.world
          ? ` | world ${f(row.world.ms)} (${row.world.buildings} b, ${row.world.tiles} t) region ${f(row.region.ms)} (${row.region.buildings} b, ${row.region.tiles} t, kept ${row.region.kept}) back ${f(row.back.ms)} move ${f(row.move.ms)}`
          : ''),
    );
    writeFileSync(out, JSON.stringify(results, null, 1));
    await context.close();
  }
}
await browser.close();
