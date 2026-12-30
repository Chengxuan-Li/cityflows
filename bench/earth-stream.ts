// Times the tile loader (src/earth/stream) on real tiles, cold, from this machine: Overture's
// buildings, OpenFreeMap's woods and the countries, built by the page's own buildTile in node
// worker threads. One run a process, so nothing is cached at the start.
//
//   npm run earth-stream -- --place 7.8494,47.9959 [--zoom 16.5] [--pitch 55] [--bearing 0]
//     [--size 1440x900] [--workers 4] [--flight 0] [--release <id>] [--tag name]
//
// --flight S: the destination is given to prepare() S seconds before the view arrives (as during a
// fly-in); times are counted from the arrival. Reports: first buildings, view full, a rule change
// finished, requests and bytes over the link, built bytes and the process's peak memory.
import { Worker } from 'node:worker_threads';
import type {
  BuildReply,
  BuildRequest,
  Camera,
  Rules,
  StreamChange,
} from '../src/earth/contract.ts';
import { current, type EarthRules } from '../src/earth/rules.ts';
import { createStream } from '../src/earth/stream/index.ts';
import { createTiles } from '../src/earth/tiles/index.ts';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i]!.replace(/^--/, ''), process.argv[i + 1]!);
const [lon, lat] = (args.get('place') ?? '7.8494,47.9959').split(',').map(Number) as [
  number,
  number,
];
const [w, h] = (args.get('size') ?? '1440x900').split('x').map(Number) as [number, number];
const camera: Camera = {
  lon,
  lat,
  zoom: Number(args.get('zoom') ?? 16.5),
  bearingDeg: Number(args.get('bearing') ?? 0),
  pitchDeg: Number(args.get('pitch') ?? 55),
  widthPx: w,
  heightPx: h,
  minZoom: 14,
};
const flightS = Number(args.get('flight') ?? 0);
const tag = args.get('tag') ?? `${lon},${lat}`;

/** A Web Worker's face on a worker thread. */
class ThreadWorker {
  onmessage: ((e: { data: BuildReply }) => void) | null = null;
  onerror: ((e: { message: string; preventDefault?: () => void }) => void) | null = null;
  private readonly t = new Worker(new URL('./earth-build-worker.ts', import.meta.url));
  constructor() {
    this.t.on('message', (data: BuildReply) => this.onmessage?.({ data }));
    this.t.on('error', (e) => this.onerror?.({ message: String(e) }));
  }
  postMessage(m: BuildRequest) {
    this.t.postMessage(m);
  }
  terminate() {
    void this.t.terminate();
  }
}

const tiles = createTiles(args.get('release') ? { release: args.get('release') } : {});
let peakRss = 0;
const sample = setInterval(() => (peakRss = Math.max(peakRss, process.memoryUsage().rss)), 50);
const changes: { t: number; c: StreamChange }[] = [];
const stream = createStream({
  fetchTile: tiles.fetchTile,
  newWorker: () => new ThreadWorker() as unknown as Worker,
  rules: current,
  maxBytes: 600e6,
  workers: Number(args.get('workers') ?? 4),
  margin: 0,
});
let arrived = 0;
stream.onChange = (c) => changes.push({ t: performance.now(), c });

const t0 = performance.now();
if (flightS > 0) {
  stream.setView({ ...camera, zoom: 4 });
  stream.prepare(camera);
  await new Promise((r) => setTimeout(r, flightS * 1000));
}
arrived = performance.now();
stream.prepare(null);
stream.setView(camera);

const until = async (test: () => boolean, ms = 180000) => {
  const start = performance.now();
  while (!test()) {
    if (performance.now() - start > ms) return false;
    await new Promise((r) => setTimeout(r, 20));
  }
  return true;
};
const s = () => stream.stats();
const full = await until(() => s().pending === 0 && s().inView > 0);
const tFull = performance.now();
const firstAdd = changes.find((x) => x.c.added.length);
const before = { ...tiles.stats() };
const shownBefore = s().shown;
const buildMsBefore = s().buildMs;
const buildsBefore = s().builds;

// A rule change: every loaded tile again, from the eye outwards.
const next: EarthRules = {
  ...current,
  version: 'bench-b',
  name: 'bench-b',
  roofShape: 'gabled',
  roofPitchDeg: 40,
  wallColours: ['#e8dcc8', '#d9c7a7'],
  roofColours: ['#8a3b2a'],
};
const tRule = performance.now();
const mark = changes.length;
stream.setRules(next as Rules);
const ruled = await until(() => {
  const done = new Set<string>();
  for (const x of changes.slice(mark))
    for (const b of x.c.rebuilt) if (b.rules === 'bench-b') done.add(`${b.tile.x}/${b.tile.y}`);
  return done.size >= shownBefore;
});
const tRuled = performance.now();
const firstRebuilt = changes.slice(mark).find((x) => x.c.rebuilt.length);
const ms = (t: number | undefined) => (t === undefined ? null : Math.round(t));
const row = {
  tag,
  camera: { lon, lat, zoom: camera.zoom, pitch: camera.pitchDeg, size: `${w}x${h}` },
  flightS,
  tilesInView: s().inView,
  firstBuildingsMs: ms(firstAdd && firstAdd.t - arrived),
  viewFullMs: full ? ms(tFull - arrived) : null,
  ruleFirstMs: ms(firstRebuilt && firstRebuilt.t - tRule),
  ruleDoneMs: ruled ? ms(tRuled - tRule) : null,
  requests: before.requests,
  MB: +(before.bytes / 1e6).toFixed(2),
  builtMB: +(s().bytes / 1e6).toFixed(1),
  builds: buildsBefore,
  buildMsMean: Math.round(buildMsBefore / Math.max(1, buildsBefore)),
  ruleBuildMsMean: Math.round(
    (s().buildMs - buildMsBefore) / Math.max(1, s().builds - buildsBefore),
  ),
  peakRssMB: Math.round(peakRss / 1e6),
  failed: changes
    .flatMap((x) => x.c.failed)
    .map((f) => `${f.tile.x}/${f.tile.y}: ${f.error}`)
    .slice(0, 5),
  source: tiles.buildingSource().source,
  sinceStartMs: ms(tFull - t0),
};
console.log(JSON.stringify(row));
clearInterval(sample);
stream.dispose();
process.exit(0);
