// Prototype (not for main): how long frames wait for shader programs on a first visit. Each run is
// a browser of its own with a new, empty profile, so that Chromium has no compiled program stored
// (what the graphics driver keeps for itself is not cleared). Every frame that is drawn is timed from
// its start until the GPU has finished it: one pixel is read back.
//   node bench/globe-with-server.mjs node bench/globe-warm.mjs <out.json> <runs> "lon|lat|dist|pitch|bearing" [query]
// A run before the first is left out: the dev server compiles its modules then.
import { chromium } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [out, runsText = '3', place = '', query = 'detail=1'] = process.argv.slice(2);
const [lon, lat, dist = '900', pitch = '38', bearing = '20'] = place.split('|');
if (!out || !lat) {
  console.error('usage: node bench/globe-warm.mjs <out.json> <runs> "lon|lat|dist|pitch|bearing"');
  process.exit(2);
}
const base = process.env.GLOBE_URL ?? 'http://localhost:5173';
const url = `${base}/dev/globe.html?lat=${lat}&lon=${lon}&dist=${dist}&pitch=${pitch}&bearing=${bearing}&${query}`;

/** Runs in the page before its own code: times the view's frames from the first on. */
function record() {
  const seen = (window.warm = { frames: [], firsts: {}, made: [], longest: 0 });
  new PerformanceObserver((list) => {
    for (const { duration } of list.getEntries()) seen.longest = Math.max(seen.longest, duration);
  }).observe({ type: 'longtask', buffered: true });
  let page;
  const watch = ({ view, tiles }) => {
    const gl = view.renderer.getContext();
    const pixel = new Uint8Array(4);
    const own = view.frame.bind(view);
    let last = performance.now();
    const known = new Set();
    /** The walls in the scene: the tiles' own, or the near detail's; those a stand-in draws apart. */
    const walls = () => {
      const found = new Set();
      for (const { made, level } of tiles.plan.slots.values()) {
        if (!made || level === 'N' || made.group.parent !== tiles.root) continue;
        const mark = (whose, mesh) => {
          const { material } = mesh;
          if (!mesh.visible || !material.userData?.lights?.windowShare) return;
          found.add(
            `${whose} ${material.customProgramCacheKey().endsWith('quick') ? 'quick' : 'own'}`,
          );
        };
        if (made.buildings)
          mark(level === 'L1' || level === 'L1-plain' ? 'tile' : 'coarse', made.buildings);
        for (const part of made.detail?.parts.values() ?? [])
          if (part.name === 'buildings' && part.group.visible)
            part.group.traverse((o) => o.material && mark('near', o));
      }
      return found;
    };
    view.frame = (now) => {
      const start = performance.now(),
        before = view.frames;
      own(now);
      const ran = performance.now() - start;
      if (view.frames > before) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      const end = performance.now();
      if (view.frames > before) {
        const frame = {
          at: Math.round(start),
          ran: Math.round(ran),
          ms: Math.round(end - start),
          gap: Math.round(start - last),
        };
        seen.frames.push(frame);
        for (const what of walls()) seen.firsts[what] ??= frame;
        // Programs that this frame made, once tiles are drawn.
        for (const program of view.renderer.info.programs) {
          if (known.has(program.id)) continue;
          known.add(program.id);
          const asked = tiles.warm?.report?.();
          if (!asked) seen.made.push({ at: frame.at, name: program.name });
        }
      }
      last = performance.now();
    };
  };
  Object.defineProperty(window, 'globe', {
    configurable: true,
    get: () => page,
    set(value) {
      page = value;
      watch(value);
    },
  });
}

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

const results = [];
for (let run = -1; run < Number(runsText); run++) {
  const profile = mkdtempSync(join(tmpdir(), 'globe-warm-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    viewport: { width: 1600, height: 900 },
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 300)));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('404'))
      errors.push(message.text().slice(0, 300));
  });
  await page.addInitScript(record);
  await page.goto(url);
  await page.waitForFunction(
    () => window.globe?.settled() && window.globe.report().tiles.length > 0,
    null,
    {
      timeout: 300000,
      polling: 100,
    },
  );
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
    };
  });
  result.turning = await page.evaluate(turning);
  result.programsAfter = await page.evaluate(() => window.globe.view.renderer.info.programs.length);
  result.errors = errors;
  await context.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  if (run < 0) continue;
  results.push(result);
  const { firsts, longestFrame, programs, turning: turned } = result;
  const of = (what) => (firsts[what] ? `${firsts[what].ms} ms at ${firsts[what].at}` : 'none');
  console.log(
    `run ${run + 1}: longest frame ${longestFrame.ms} ms at ${longestFrame.at}, longest task ${result.longestTaskMs} ms, settled ${result.settledAt}; ` +
      ['coarse quick', 'coarse own', 'tile quick', 'tile own', 'near quick', 'near own']
        .map((what) => `${what} ${of(what)}`)
        .join('; ') +
      `; programs ${JSON.stringify(programs)}, after turning ${result.programsAfter}; turning ${turned.medianMs} / ${turned.p95Ms} ms, ${(turned.triangles / 1e6).toFixed(1)} M triangles, ${turned.calls} calls` +
      (errors.length ? `; ERRORS ${errors.join(' | ')}` : ''),
  );
}
writeFileSync(out, JSON.stringify(results, null, 1));
