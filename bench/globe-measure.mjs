// Prototype (not for main): timings of the globe prototype. Each run opens a fresh browser
// context (empty tile cache and HTTP cache), loads a place, loads it again from the tile cache,
// and for whole views changes the rules and moves the camera.
//   node bench/globe-measure.mjs <out.json> <reps> <tiles|views|all|again> [query]
// `again` skips the rule changes and enters each place a third time, with the workers running.
// The times are those of the tiles' own views. The near detail, which the page builds beside them unless
// `query` says `detail=0`, is waited for before the page is loaded again, so that all of it is stored too.
// `hits` and `tiles` are of every level. Until Task 3B only zoom 14 was stored and counted, and an edit built
// every tile it touched: rows from before then cannot be compared with these.
// The exit code is 1 if a page or its console had an error, a tile or near detail failed, or what was built
// was not stored in time, so that the second visit was partly a first one. What the browser's store refused
// or the page did not want to store is in `cache` of the row.
// Uses the server at GLOBE_URL (bench/globe-with-server.mjs sets it), else the dev server on port 5173.
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { exitCode, listenTo, pageProblems, saidAtOnce } from './globe-problems.ts';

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
      tiles: r.tiles.length,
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

/** Waits until the near detail is in and the workers have stored all that they built: a value for each tile,
 * and one for each near detail (four with `block=quarter`), but for what they say they left out. */
const stored = async (page, problems) => {
  await page.waitForFunction(() => window.globe.settled(), null, { timeout: 300000, polling: 100 });
  if (query.includes('cache=0')) return { tiles: 0, bytes: 0 };
  for (let i = 0; ; i++) {
    const { wanted, bytes, ...stats } = await page.evaluate(async () => {
      const { tiles, near, store } = window.globe.report();
      const units = window.globe.settings.block === 'quarter' ? 4 : 1;
      const built = tiles.filter(({ state }) => state === 'complete').length;
      // One that lacks a layer is not stored, which is told once whatever it is made of. One without the
      // car parks that the importer always leaves out is (`lasting`).
      const nearDone = near.filter(({ state }) => state === 'done');
      const values = nearDone.reduce(
        (sum, { reason, lasting }) => sum + (reason && !lasting ? 1 : units),
        0,
      );
      // By what the workers say: the store itself has the facts of buildings among its values.
      const { stored, skipped, refused } = store.tiles;
      const { bytes } = await window.globe.tiles.cache('stats');
      return { tiles: stored, bytes, skipped, refused, wanted: built + values };
    });
    const row = { ...stats, bytes };
    if (stats.tiles + stats.skipped + stats.refused >= wanted) return row;
    if (i === 400) {
      problems.push(`${stats.tiles} of ${wanted} tiles were stored`);
      return row;
    }
    await page.waitForTimeout(100);
  }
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

const results = [],
  all = [];
for (const scenario of scenarios) {
  for (let rep = 0; rep < reps; rep++) {
    const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const page = await context.newPage();
    const problems = [];
    listenTo(page, saidAtOnce(problems));
    const url = `${base}/dev/globe.html?lat=${scenario.lat}&lon=${scenario.lon}&dist=1400&pitch=32${
      scenario.query ? `&${scenario.query}` : ''
    }${query ? `&${query}` : ''}`;
    const row = { name: scenario.name, kind: scenario.kind, rep, url };

    await page.goto(url);
    await idle(page);
    row.cold = await read(page);
    row.cold.worstCpu = Math.max(0, ...row.cold.stats.map(cpuOf));
    row.cache = await stored(page, problems);
    problems.push(...(await pageProblems(page)));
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
      // A world rule: the buildings that it draws otherwise, put into the tiles that are there.
      row.world = await changed(page, () => {
        const sheets = window.globe.sheets();
        sheets.world['height.default'] = 13;
        window.globe.setSheets(sheets);
      });
      // A region on a 2 km square: the tiles it touches are built again whole, since its outline is drawn
      // on their ground.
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
      // Back to the rules the page opened with: of those tiles the ones that the square touched are read
      // from the store, and in the others the buildings are changed back.
      row.back = await changed(page, () => {
        const sheets = window.globe.sheets();
        sheets.world['height.default'] = 10;
        delete sheets.region;
        window.globe.setSheets(sheets);
      });
      // One tile to the east: what comes into view, or is nearer now and drawn at a finer level.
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
    // Not at rest: the near detail of the tiles after the edits may still be on its way.
    problems.push(...(await pageProblems(page, false)));
    row.problems = [...new Set(problems)];
    all.push(...row.problems.map((problem) => `${scenario.name} #${rep}: ${problem}`));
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
process.exitCode = exitCode(all);
