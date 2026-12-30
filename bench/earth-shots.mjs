// Drives the public preview (earth.html) as a visitor does, saves pictures and prints the page's own
// timings. For each place: the words are typed and submitted, the camera flies down, the picture
// `<name>-town.png` is taken when the view is full, then `<name>-street.png` near the ground.
//   node bench/earth-shots.mjs <out-dir> "name|words[|lat,lon[,bearing]]" ...
// The third part is where the street picture is taken from; without it, the place's centre.
// `--globe` first saves the globe, the search box and a moment of the first flight.
// EARTH_URL is the page (default: the dev server on port 5173). The exit code is 1 when the
// console said an error or a warning.
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const args = process.argv.slice(2);
const globe = args.includes('--globe');
const [out, ...places] = args.filter((arg) => arg !== '--globe');
const url = process.env.EARTH_URL ?? 'http://localhost:5173/earth.html';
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
const problems = [];
const results = [];

const open = async (address = '') => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(String(error)));
  await page.goto(url + address);
  await page.waitForFunction(() => window.earth?.map.loaded(), null, { timeout: 60000 });
  return page;
};
/** Waits until the tiles in view are built, the map is drawn and nothing moves. */
const settled = async (page) => {
  await page.waitForFunction(
    () => {
      const { map, report } = window.earth;
      const { pending, tiles } = report();
      return !pending && tiles > 0 && !map.isMoving() && map.areTilesLoaded();
    },
    null,
    { timeout: 120000, polling: 100 },
  );
  await page.waitForTimeout(1500);
};

let first = globe;
for (const text of places) {
  const [name, words, street] = text.split('|');
  const page = await open();
  if (first) {
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${out}/globe.png` });
  }
  await page.fill('#words', words);
  if (first) await page.screenshot({ path: `${out}/search.png` });
  await page.press('#words', 'Enter');
  if (first) {
    await page.waitForFunction(() => window.earth.map.isMoving(), null, { timeout: 20000 });
    await page.waitForTimeout(2200);
    await page.screenshot({ path: `${out}/flight.png` });
  }
  await page.waitForFunction(() => window.earth.times.arrived, null, { timeout: 60000 });
  if (first) await page.screenshot({ path: `${out}/arrival.png` });
  first = false;
  await settled(page);
  const report = await page.evaluate(() => {
    const { times, ...rest } = window.earth.report();
    const from = (ms) => ms && Math.round(ms - times.arrived) / 1000;
    const heap = Math.round((performance.memory?.usedJSHeapSize ?? 0) / 2 ** 20);
    return {
      ...rest,
      flightS: Math.round(times.arrived - times.chosen) / 1000,
      firstS: from(times.first),
      fullS: from(times.full),
      heapMB: heap,
      hash: location.hash,
    };
  });
  await page.screenshot({ path: `${out}/${name}-town.png` });
  // Frames a second while the view turns: what a visitor who looks round gets.
  const framesS = await page.evaluate(async () => {
    const { map } = window.earth;
    const bearing = map.getBearing();
    const from = performance.now();
    let frames = 0;
    while (performance.now() - from < 2000) {
      map.setBearing(bearing + (performance.now() - from) / 200);
      await new Promise(requestAnimationFrame);
      frames++;
    }
    map.setBearing(bearing);
    return frames / 2;
  });
  const [lat, lon, bearing = 30] = street?.split(',').map(Number) ?? [];
  await page.evaluate(
    ([lat, lon, bearing]) => {
      const { map } = window.earth;
      map.jumpTo({ center: lat ? [lon, lat] : map.getCenter(), zoom: 19.6, pitch: 79, bearing });
    },
    [lat, lon, bearing],
  );
  await settled(page);
  await page.screenshot({ path: `${out}/${name}-street.png` });
  results.push({ name, framesS, ...report });
  console.log(JSON.stringify(results.at(-1)));
  await page.close();
}
await browser.close();
for (const problem of new Set(problems)) console.log('PROBLEM', problem);
process.exitCode = problems.length ? 1 : 0;
