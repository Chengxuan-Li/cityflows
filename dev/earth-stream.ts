// Cold-load timing of the tile loader in a browser (dev/earth-stream.html): the page's fetchTile and
// buildTile in Web Workers, nothing drawn. Query: place=lon,lat zoom pitch bearing flight (s)
// workers release. The result is shown and left in `window.earthStreamResult` for probes.
import type { Camera, Rules, StreamChange } from '../src/earth/contract';
import { current } from '../src/earth/rules';
import { createStream } from '../src/earth/stream';
import { createTiles } from '../src/earth/tiles';

const q = new URLSearchParams(location.search);
const [lon, lat] = (q.get('place') ?? '7.8494,47.9959').split(',').map(Number) as [number, number];
const camera: Camera = {
  lon,
  lat,
  zoom: Number(q.get('zoom') ?? 16.5),
  bearingDeg: Number(q.get('bearing') ?? 0),
  pitchDeg: Number(q.get('pitch') ?? 55),
  widthPx: innerWidth,
  heightPx: innerHeight,
  minZoom: 14,
};
const flightS = Number(q.get('flight') ?? 0);
const out = document.querySelector<HTMLPreElement>('#out')!;

const tiles = createTiles(q.get('release') ? { release: q.get('release')! } : {});
const changes: { t: number; c: StreamChange }[] = [];
const fetches: number[] = [];
const timedFetch: typeof tiles.fetchTile = (z, x, y, signal) => {
  const t = performance.now();
  return tiles.fetchTile(z, x, y, signal).then((f) => {
    fetches.push(performance.now() - t);
    return f;
  });
};
const stream = createStream({
  fetchTile: timedFetch,
  newWorker: () =>
    new Worker(new URL('../src/earth/build.worker.ts', import.meta.url), { type: 'module' }),
  rules: current,
  maxBytes: 600e6,
  workers: q.get('workers') ? Number(q.get('workers')) : undefined,
  margin: 0,
});
stream.onChange = (c) => changes.push({ t: performance.now(), c });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(test: () => boolean, ms = 180000) {
  const start = performance.now();
  while (!test()) {
    if (performance.now() - start > ms) return false;
    await wait(20);
  }
  return true;
}

async function run() {
  const t0 = performance.now();
  if (flightS > 0) {
    stream.setView({ ...camera, zoom: 4 });
    stream.prepare(camera);
    await wait(flightS * 1000);
  }
  const arrived = performance.now();
  stream.prepare(null);
  stream.setView(camera);
  const s = () => stream.stats();
  const full = await until(() => s().pending === 0 && s().inView > 0);
  const tFull = performance.now();
  const firstAdd = changes.find((x) => x.c.added.length);
  const net = { ...tiles.stats() };
  const shown = s().shown;
  const next = {
    ...current,
    version: 'probe-b',
    name: 'probe-b',
    roofShape: 'gabled',
    roofPitchDeg: 40,
    wallColours: ['#e8dcc8', '#d9c7a7'],
    roofColours: ['#8a3b2a'],
  } as Rules;
  const mark = changes.length;
  const tRule = performance.now();
  stream.setRules(next);
  const ruled = await until(() => {
    const done = new Set<string>();
    for (const x of changes.slice(mark))
      for (const b of x.c.rebuilt) if (b.rules === 'probe-b') done.add(`${b.tile.x}/${b.tile.y}`);
    return done.size >= shown;
  });
  const tRuled = performance.now();
  const ms = (t: number | undefined) => (t === undefined ? null : Math.round(t));
  const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return {
    place: `${lon},${lat}`,
    zoom: camera.zoom,
    pitch: camera.pitchDeg,
    size: `${innerWidth}x${innerHeight}`,
    flightS,
    workers: navigator.hardwareConcurrency,
    tilesInView: s().inView,
    firstBuildingsMs: ms(firstAdd && firstAdd.t - arrived),
    viewFullMs: full ? ms(tFull - arrived) : null,
    ruleDoneMs: ruled ? ms(tRuled - tRule) : null,
    requests: net.requests,
    MB: +(net.bytes / 1e6).toFixed(2),
    builtMB: +(s().bytes / 1e6).toFixed(1),
    buildMsMean: Math.round(s().buildMs / Math.max(1, s().builds)),
    heapMB: memory ? Math.round(memory.usedJSHeapSize / 1e6) : null,
    fetchMs: fetches.map(Math.round),
    source: tiles.buildingSource().source,
    failed: changes.flatMap((x) => x.c.failed).length,
    sinceStartMs: ms(tFull - t0),
  };
}

run().then(
  (result) => {
    (window as unknown as { earthStreamResult: unknown }).earthStreamResult = result;
    out.textContent = JSON.stringify(result, null, 1);
    stream.dispose();
  },
  (error: unknown) => {
    (window as unknown as { earthStreamResult: unknown }).earthStreamResult = {
      error: String(error),
    };
    out.textContent = String(error);
  },
);
