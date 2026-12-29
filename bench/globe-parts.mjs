// Prototype (not for main): opens the globe prototype at a place and saves a picture each time a part
// of its near detail is attached (dev/globe/detail-layer.ts), and when each part was made.
//   node bench/globe-with-server.mjs node bench/globe-parts.mjs <out-dir> "lon|lat|dist|pitch|bearing" [query]
// Writes `part-1-streets.png` and so on (with `block=quarter` in the query, `part-1-q3-streets.png`)
// and `parts.json`: `atMs` counts from the start of the worker's job. A part without anything in it
// has a line there and no picture. The page is held while a picture is taken, so that no part is
// missed; when each would have been drawn is in the report of bench/globe-shots.mjs (`detailParts`).
// The exit code is 1 if the page or its console had an error, or a near detail is not whole in the end.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { exitCode, listenTo, pageProblems } from './globe-problems.ts';

const [out, place = '', query = ''] = process.argv.slice(2);
const [lon, lat, dist = '900', pitch = '38', bearing = '20'] = place.split('|');
if (!out || !lat) {
  console.error('usage: node bench/globe-parts.mjs <out-dir> "lon|lat|dist|pitch|bearing" [query]');
  process.exit(2);
}
const base = process.env.GLOBE_URL ?? 'http://localhost:5173';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  channel: 'chromium',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const problems = [];
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  listenTo(page, problems);
  await page.goto(
    `${base}/dev/globe.html?lat=${lat}&lon=${lon}&dist=${dist}&pitch=${pitch}&bearing=${bearing}&detail=1${query ? `&${query}` : ''}`,
  );
  await page.waitForFunction(() => window.globe?.tiles, null, { timeout: 60000 });
  await page.evaluate(() => {
    const { tiles } = window.globe;
    const { staging } = tiles.plan;
    const { details } = tiles;
    const frame = staging.frame.bind(staging);
    const join = details.join.bind(details);
    const attached = (window.attached = { held: false, parts: [] });
    // The near detail joins a part at a time, and waits after each until the picture is taken.
    staging.frame = () => {
      if (attached.held) return [];
      return staging.waiting[0]?.key.startsWith('N ') ? staging.waiting.splice(0, 1) : frame();
    };
    details.join = (layer, part, asked) => {
      join(layer, part, asked);
      const { name, block, blocks, bytes, atMs, empty } = part;
      attached.parts.push({ name, block, blocks, bytes, atMs, empty });
      attached.held = !empty;
    };
  });
  const pictures = [];
  for (;;) {
    await page.waitForFunction(
      () => {
        const { attached, globe } = window;
        if (attached.held) return true;
        if (!globe.settled()) return false;
        if (attached.parts.length) return true;
        // It is at rest too before anything is asked for, and where no part will come.
        const { near } = globe.report();
        return near.length && !near.some(({ state }) => ['queued', 'building'].includes(state));
      },
      null,
      { timeout: 240000, polling: 50 },
    );
    const { held, parts } = await page.evaluate(() => window.attached);
    if (!held) break;
    const { name, block, blocks } = parts.at(-1);
    // Its shaders compile and its buffers go to the GPU in the first pictures that have it.
    await page.waitForTimeout(700);
    const file = `part-${parts.length}-${blocks > 1 ? `q${block}-` : ''}${name}.png`;
    await page.locator('#view').screenshot({ path: `${out}/${file}` });
    pictures[parts.length - 1] = file;
    await page.evaluate(() => void (window.attached.held = false));
  }
  const parts = await page.evaluate(() => window.attached.parts);
  const list = parts.map(({ atMs, ...part }, i) => ({
    ...part,
    atMs: Math.round(atMs),
    picture: pictures[i] ?? null,
  }));
  writeFileSync(`${out}/parts.json`, JSON.stringify(list, null, 1));
  for (const { name, block, atMs, picture } of list)
    console.log(`${String(atMs).padStart(6)} ms  ${block} ${name}${picture ? `  ${picture}` : ''}`);
  problems.push(...(await pageProblems(page)));
} catch (error) {
  problems.push(String(error).slice(0, 600));
} finally {
  await browser.close();
}
process.exitCode = exitCode(problems);
