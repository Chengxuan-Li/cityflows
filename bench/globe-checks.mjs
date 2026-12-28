// Prototype (not for main): what the globe page's frames cost while something changes, each check
// saved as <out-dir>/<prefix><check>.json (GLOBE_SHOT_PREFIX, as for globe-shots.mjs).
//   node bench/globe-with-server.mjs node bench/globe-checks.mjs <out-dir> [edit] [look] [move] [trace]
// edit: a rule for the walls' colour; the programs before and after it.
// look: from the Model city to the plain look and back.
// move: the camera goes 1.5 km in 9 s over the vines and woods at Burkheim; the choices of the trees.
// trace: a first visit at street level in Freiburg, with what the GPU process did in the longest
// frames. The first of three visits is left out; what it compiled is then in the driver's store.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { atRest, browserArgs, record } from './globe-frames.mjs';

const [out, ...asked] = process.argv.slice(2);
if (!out) {
  console.error('usage: node bench/globe-checks.mjs <out-dir> [edit] [look] [move] [trace]');
  process.exit(2);
}
const base = process.env.GLOBE_URL ?? 'http://localhost:5173';
const freiburg = 'lat=47.9959&lon=7.8522&dist=900&pitch=38&bearing=20&detail=1';

async function open(query, traced) {
  const browser = await chromium.launch({ channel: 'chromium', args: browserArgs });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 300)));
  await page.addInitScript(record);
  const stop = await traced?.(browser);
  await page.goto(`${base}/dev/globe.html?${query}`);
  await atRest(page);
  return { browser, page, errors, stop };
}
const programs = (page) =>
  page.evaluate(() => {
    const { kinds, programs, notAhead, failed, coldStandIns } = window.globe.report().programs;
    return { look: window.globe.view.style, kinds, programs, notAhead, failed, coldStandIns };
  });
const drawn = (page) => page.evaluate(() => window.warm.frames.length);
/** The frames since `from`. */
const frames = (page, from) =>
  page.evaluate((from) => {
    const since = window.warm.frames.slice(from);
    const times = since.map(({ ms }) => ms).sort((a, b) => a - b);
    const at = (share) => times[Math.min(times.length - 1, Math.floor(times.length * share))];
    return { count: times.length, medianMs: at(0.5), p95Ms: at(0.95), longestMs: at(1) };
  }, from);

const checks = {
  async edit() {
    const { browser, page, errors } = await open(freiburg);
    const before = await programs(page),
      from = await drawn(page);
    await page.evaluate(() => {
      const sheets = window.globe.sheets();
      sheets.world['wall.colour'] = { '#d02020': 1 };
      window.globe.setSheets(sheets);
    });
    await page.waitForTimeout(300);
    await atRest(page);
    const result = { before, after: await programs(page), frames: await frames(page, from) };
    await browser.close();
    return { ...result, errors };
  },

  async look() {
    const { browser, page, errors } = await open(freiburg);
    const result = { before: await programs(page) };
    for (const look of ['plain', 'model']) {
      const from = await drawn(page);
      const ms = await page.evaluate(async (look) => {
        const start = performance.now();
        await window.globe.view.changeLook(look);
        return Math.round(performance.now() - start);
      }, look);
      await page.waitForTimeout(1500);
      result[look] = { ms, ...(await programs(page)), frames: await frames(page, from) };
    }
    await browser.close();
    return { ...result, errors };
  },

  async move() {
    const { browser, page, errors } = await open(
      'lat=48.1009&lon=7.5838&dist=900&pitch=30&bearing=270&detail=2',
    );
    const from = await drawn(page);
    const moved = await page.evaluate(async () => {
      const { view, tiles } = window.globe;
      const pose = view.pose();
      const trees = [],
        choicesMs = [];
      const follow = tiles.details.followTrees.bind(tiles.details);
      tiles.details.followTrees = (...all) => {
        const start = performance.now();
        follow(...all);
        const ms = performance.now() - start;
        if (ms > 1) choicesMs.push(Math.round(ms));
      };
      const start = performance.now();
      for (let n = 0; ; n++) {
        const share = (performance.now() - start) / 9000;
        if (share > 1) break;
        view.look(pose.x + 1500 * share, pose.z, pose.distance, pose.pitch, pose.bearing);
        await new Promise((done) => requestAnimationFrame(done));
        if (n % 25 === 0) trees.push({ atM: Math.round(1500 * share), ...tiles.report().trees });
      }
      return { trees, choicesMs };
    });
    const result = { ...moved, frames: await frames(page, from) };
    await atRest(page);
    result.atRest = await page.evaluate(() => window.globe.report().trees);
    await browser.close();
    return { ...result, errors };
  },

  async trace() {
    const runs = [];
    for (let run = 0; run < 3; run++) {
      const events = [];
      const { browser, page, stop } = await open(
        'lat=47.9959&lon=7.8522&dist=250&pitch=15&bearing=20&detail=1',
        async (browser) => {
          const cdp = await browser.newBrowserCDPSession();
          cdp.on('Tracing.dataCollected', ({ value }) => events.push(...value));
          await cdp.send('Tracing.start', {
            transferMode: 'ReportEvents',
            traceConfig: {
              recordMode: 'recordAsMuchAsPossible',
              includedCategories: [
                'gpu',
                'gpu.angle',
                'disabled-by-default-gpu.angle',
                '__metadata',
              ],
            },
          });
          return async () => {
            const done = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
            await cdp.send('Tracing.end');
            await done;
          };
        },
      );
      const timed = await page.evaluate(() => window.warm.frames);
      await stop();
      await browser.close();
      if (run) runs.push(summary(events, timed));
    }
    return { runs };
  },
};

/** What the main thread of the GPU process did in the longest frames, milliseconds. */
function summary(events, timed) {
  const spans = events.filter(({ ph }) => ph === 'X');
  // The two clocks meet at the end of the longest wait for the GPU, a read of one pixel.
  const read = spans
    .filter(({ name }) => name === 'GLES2::ReadPixels')
    .reduce((a, b) => (b.dur > a.dur ? b : a));
  const waited = timed.reduce((a, b) => (b.ms - b.ran > a.ms - a.ran ? b : a));
  const offset = (read.ts + read.dur) / 1000 - (waited.at + waited.ms);
  const { tid } = spans.find(({ name }) => name === 'CommandBufferStub::OnAsyncFlush');
  const within = (name, from, to) =>
    Math.round(
      spans
        .filter((e) => e.name === name && e.tid === tid && e.ts < to && e.ts + e.dur > from)
        .reduce((sum, e) => sum + Math.min(to, e.ts + e.dur) - Math.max(from, e.ts), 0) / 1000,
    );
  return [...timed]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 7)
    .map((frame) => {
      const from = (frame.at + offset) * 1000,
        to = from + frame.ms * 1000;
      return {
        ...frame,
        gpuMain: {
          workerCanvases: within('RendererBlinkWorker', from, to),
          webgl: within('WebGL', from, to),
          linkWaits: within('Program::MainLinkLoadEvent::wait', from, to),
          compiles: within('D3DCompile', from, to),
        },
      };
    });
}

mkdirSync(out, { recursive: true });
for (const name of asked.length ? asked : Object.keys(checks)) {
  const result = await checks[name]();
  const file = `${out}/${process.env.GLOBE_SHOT_PREFIX ?? ''}${name}.json`;
  writeFileSync(file, JSON.stringify(result, null, 1));
  console.log(`${name}: ${JSON.stringify(result).slice(0, 1500)}`);
}
