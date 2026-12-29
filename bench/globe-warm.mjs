// Prototype (not for main): how long frames wait for shader programs on a first visit. Each run is
// a browser of its own with a new, empty profile, so that Chromium has no compiled program stored
// (what the graphics driver keeps for itself is not cleared). Every frame that is drawn is timed from
// its start until the GPU has finished it: one pixel is read back.
//   node bench/globe-with-server.mjs node bench/globe-warm.mjs <out.json> <runs> "lon|lat|dist|pitch|bearing" [query]
// A run before the first is left out: the dev server compiles its modules then. With
// GLOBE_NO_PARALLEL=1 the browser says that it lacks KHR_parallel_shader_compile, as some do. With
// GLOBE_STORED=1 each run is a second visit: a first one filled the browser's store of tiles, and the
// compiled programs that it left in the profile are deleted. The exit code is 1 if a page or its console
// had an error, or a tile or near detail was not there at rest; the run that is left out counts too.
import { chromium } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atRest, browserArgs, hideParallel, record } from './globe-frames.mjs';
import { exitCode, listenTo, pageProblems } from './globe-problems.ts';

const [out, runsText = '3', place = '', query = 'detail=1'] = process.argv.slice(2);
const [lon, lat, dist = '900', pitch = '38', bearing = '20'] = place.split('|');
if (!out || !lat) {
  console.error('usage: node bench/globe-warm.mjs <out.json> <runs> "lon|lat|dist|pitch|bearing"');
  process.exit(2);
}
const base = process.env.GLOBE_URL ?? 'http://localhost:5173';
const url = `${base}/dev/globe.html?lat=${lat}&lon=${lon}&dist=${dist}&pitch=${pitch}&bearing=${bearing}&${query}`;

/** Frame times of a turning camera at rest over its tiles, and what one frame draws in all passes. */
const turning = async () => {
  const { view } = window.globe;
  const pose = view.pose();
  const next = () =>
    new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const turn = (by) =>
    view.look(pose.x, pose.z, pose.distance, pose.pitch, pose.bearing + by * 1.5);
  for (let i = 0; i < 12; i++) (turn(i), await next());
  const from = window.warm.frames.length;
  for (let i = 0; i < 40; i++) (turn(i % 20), await next());
  const times = window.warm.frames.slice(from).map(({ ms }) => ms);
  const { info } = view.renderer;
  info.autoReset = false;
  info.reset();
  const before = view.frames;
  turn(0);
  await next();
  // Two may have been drawn by now.
  const drew = Math.max(1, view.frames - before);
  const calls = info.render.calls / drew,
    triangles = info.render.triangles / drew;
  info.autoReset = true;
  times.sort((a, b) => a - b);
  return {
    medianMs: times[times.length >> 1],
    p95Ms: times[Math.floor(times.length * 0.95)],
    calls,
    triangles,
  };
};

const results = [],
  problems = [],
  browsers = [];
for (let run = -1; run < Number(runsText); run++) {
  const profile = mkdtempSync(join(tmpdir(), 'globe-warm-'));
  try {
    await visits(run, profile);
  } finally {
    // Of a run that failed one may still be open.
    for (const browser of browsers.splice(0)) await browser.close().catch(() => undefined);
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      console.error(`the profile of run ${run + 1} is left behind: ${error.code}`);
    }
  }
}
writeFileSync(out, JSON.stringify(results, null, 1));
process.exitCode = exitCode(problems);

async function visits(run, profile) {
  const launch = async () => {
    const browser = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      viewport: { width: 1600, height: 900 },
      args: browserArgs,
    });
    browsers.push(browser);
    return browser;
  };
  const errors = [];
  if (process.env.GLOBE_STORED) {
    const first = await launch();
    const page = await first.newPage();
    listenTo(page, errors);
    await page.goto(url);
    await atRest(page);
    errors.push(...(await pageProblems(page)));
    // The last near detail is stored after it is drawn.
    await page.waitForTimeout(5000);
    await first.close();
    for (const dir of ['', 'Default/'])
      for (const name of ['ShaderCache', 'GrShaderCache', 'GPUCache', 'GraphiteDawnCache'])
        rmSync(join(profile, dir + name), { recursive: true, force: true, maxRetries: 5 });
  }
  const context = await launch();
  const page = await context.newPage();
  listenTo(page, errors);
  if (process.env.GLOBE_NO_PARALLEL) await page.addInitScript(hideParallel);
  await page.addInitScript(record);
  await page.goto(url);
  await atRest(page);
  const result = await page.evaluate(() => {
    const { warm, globe } = window;
    const gl = globe.view.renderer.getContext();
    const longest = warm.frames.reduce((a, b) => (b.ms > a.ms ? b : a));
    return {
      settledAt: Math.round(performance.now()),
      drawn: warm.frames.length,
      longestFrame: longest,
      over100: warm.frames.filter(({ ms }) => ms > 100),
      longestTaskMs: Math.round(warm.longest),
      firsts: warm.firsts,
      parallel: Boolean(gl.getExtension('KHR_parallel_shader_compile')),
      programs: globe.report().programs ?? { programs: globe.view.renderer.info.programs.length },
      trees: globe.report().trees,
      /** What was read of the store of tiles, and what it did not have. */
      store: globe.report().store,
    };
  });
  result.turning = await page.evaluate(turning);
  result.programsAfter = await page.evaluate(() => window.globe.view.renderer.info.programs.length);
  errors.push(...(await pageProblems(page)));
  result.errors = errors;
  problems.push(...errors.map((problem) => `run ${run + 1}: ${problem}`));
  await context.close();
  if (run < 0) return;
  results.push(result);
  const { firsts, longestFrame, programs, turning: turned } = result;
  const of = (what) => (firsts[what] ? `${firsts[what].ms} ms at ${firsts[what].at}` : 'none');
  console.log(
    `run ${run + 1}: longest frame ${longestFrame.ms} ms at ${longestFrame.at}, longest task ${result.longestTaskMs} ms, settled ${result.settledAt}; ` +
      ['coarse quick', 'coarse own', 'tile quick', 'tile own', 'near quick', 'near own']
        .map((what) => `${what} ${of(what)}`)
        .join('; ') +
      `; store ${JSON.stringify(result.store?.tiles)}; programs ${JSON.stringify(programs)}, after turning ${result.programsAfter}; turning ${turned.medianMs} / ${turned.p95Ms} ms, ${(turned.triangles / 1e6).toFixed(1)} M triangles, ${turned.calls} calls` +
      (errors.length ? `; ERRORS ${errors.join(' | ')}` : ''),
  );
}
