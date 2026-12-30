// Drives the public preview (earth.html) as a visitor does, saves pictures and prints the page's own
// timings. For each place: the words are typed and submitted, the camera flies down, the picture
// `<name>-town.png` is taken when the view is full, then `<name>-street.png` near the ground.
//   node bench/earth-shots.mjs <out-dir> "name|words[|lat,lon]" ...
// The street picture is taken in the longest straight street near the third part, or near the place's
// centre, from about 6 m over the ground.
// EARTH_SLOW=1 stands in for a mid-range laptop: the page's thread four times slower and the page's
// requests at Chrome's "Fast 4G"; both reach the workers as well where Chrome lets them (printed).
// EARTH_PAN=1 then pans on for some kilometres and back, and prints what the graphics card holds.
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
  const reached = process.env.EARTH_SLOW ? await slowDown(page) : undefined;
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(String(error)));
  await page.goto(url + address);
  await page.waitForFunction(() => window.earth?.map.loaded(), null, { timeout: 60000 });
  return { page, reached };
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

/** In the page: puts the camera in a street, looking along it; gives its height, metres. */
const standInStreet = async (near) => {
  const { map } = window.earth;
  const middle = near ? { lng: near[1], lat: near[0] } : map.getCenter();
  map.jumpTo({ center: middle, zoom: 16.5, pitch: 0, bearing: 0 });
  await new Promise((resolve) => map.once('idle', resolve));
  const [mx, my] = [111320 * Math.cos((middle.lat * Math.PI) / 180), 110574];
  const at = ([lon, lat]) => [(lon - middle.lng) * mx, (lat - middle.lat) * my];
  let best = { worth: -Infinity };
  for (const { geometry, properties } of map.querySourceFeatures('openmaptiles', {
    sourceLayer: 'transportation',
  })) {
    // Old towns' streets are for walking: a `path` to the map.
    if (
      !['minor', 'tertiary', 'secondary'].includes(properties.class) &&
      properties.subclass !== 'pedestrian'
    )
      continue;
    if (properties.brunnel) continue;
    const lines =
      geometry.type === 'LineString'
        ? [geometry.coordinates]
        : geometry.type === 'MultiLineString'
          ? geometry.coordinates
          : [];
    for (const line of lines)
      for (let i = 1; i < line.length; i++) {
        const [a, b] = [at(line[i - 1]), at(line[i])];
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const away = Math.hypot(a[0] + b[0], a[1] + b[1]) / 2;
        const worth = Math.min(long, 120) - away * 0.4;
        if (long > 25 && worth > best.worth) best = { worth, a, b, long };
      }
  }
  if (!best.a) throw new Error('No street here');
  const { a, b, long } = best;
  const [east, north] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
  const [zoom, pitch] = [20.9, 81];
  // How far the camera is behind the point it looks at, and how high.
  const pixel = (40075017 * Math.cos((middle.lat * Math.PI) / 180)) / (512 * 2 ** zoom);
  const far = (map.getContainer().clientHeight / 2 / Math.tan((36.87 * Math.PI) / 360)) * pixel;
  const behind = far * Math.sin((pitch * Math.PI) / 180) + 3;
  map.jumpTo({
    center: [middle.lng + (a[0] + east * behind) / mx, middle.lat + (a[1] + north * behind) / my],
    zoom,
    pitch,
    bearing: (Math.atan2(east, north) * 180) / Math.PI,
  });
  return Math.round(far * Math.cos((pitch * Math.PI) / 180) * 10) / 10;
};

/** Slows a page and its workers down. */
const slowDown = async (page) => {
  const cdp = await page.context().newCDPSession(page);
  // "Fast 4G" as Chrome's own tools have it: 9 Mbit/s down, 1.5 up (each times 0.9), 165 ms.
  const net = {
    offline: false,
    latency: 165,
    downloadThroughput: 1012500,
    uploadThroughput: 168750,
  };
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', net);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const reached = { workers: 0, network: 0, cpu: 0 };
  const waiting = new Map();
  let id = 0;
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const answer = JSON.parse(message);
    const what = waiting.get(answer.id);
    if (what && !answer.error) reached[what]++;
    waiting.delete(answer.id);
  });
  cdp.on('Target.attachedToTarget', ({ sessionId }) => {
    reached.workers++;
    const send = (method, params, what) => {
      waiting.set(++id, what);
      const message = JSON.stringify({ id, method, params });
      cdp.send('Target.sendMessageToTarget', { sessionId, message }).catch(() => {});
    };
    send('Network.enable', {});
    send('Network.emulateNetworkConditions', net, 'network');
    send('Emulation.setCPUThrottlingRate', { rate: 4 }, 'cpu');
    send('Runtime.runIfWaitingForDebugger', {});
  });
  await cdp.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: false,
  });
  return reached;
};

/** What the page holds as it pans to the east and back, in steps. */
const pan = async (page) => {
  const steps = [];
  const start = await page.evaluate(() => window.earth.map.getCenter());
  for (const away of [0, 0.02, 0.04, 0.06, 0.08, 0.04, 0]) {
    await page.evaluate(
      ([lng, lat]) => window.earth.map.easeTo({ center: [lng, lat], duration: 1200 }),
      [start.lng + away, start.lat],
    );
    await page.waitForTimeout(1300);
    await settled(page);
    steps.push(
      await page.evaluate((away) => {
        const { tiles, geometries, bytes, room } = window.earth.report();
        const mb = (n) => Math.round(n / 2 ** 20);
        return { away, tiles, geometries, meshesMB: mb(bytes), roomMB: mb(room) };
      }, away),
    );
  }
  return steps;
};

let first = globe;
for (const text of places) {
  const [name, words, spot] = text.split('|');
  const { page, reached } = await open();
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
  const near = spot?.split(',').map(Number);
  const eye = await page.evaluate(standInStreet, near);
  await settled(page);
  await page.screenshot({ path: `${out}/${name}-street.png` });
  results.push({ name, framesS, eyeM: eye, ...report });
  console.log(JSON.stringify(results.at(-1)));
  if (reached) console.log('slowed workers', JSON.stringify(reached));
  if (process.env.EARTH_PAN) {
    await page.evaluate(() => window.earth.map.jumpTo({ zoom: 15.7, pitch: 60 }));
    for (const step of await pan(page)) console.log(JSON.stringify(step));
  }
  await page.close();
}
await browser.close();
for (const problem of new Set(problems)) console.log('PROBLEM', problem);
process.exitCode = problems.length ? 1 : 0;
