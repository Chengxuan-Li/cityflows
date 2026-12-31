/// <reference lib="webworker" />
import { decodeCore, type Core } from './core';
import { createCoreRunner, type CoreRecords, type CoreRunner } from './core-run';
import {
  addDayRoads,
  countsAt,
  countsPath,
  createDayRoads,
  DAY_COUNTS_KIND,
  DAY_HEAD_KIND,
  DAY_NETWORK_KIND,
  DAY_PART_KIND,
  DAY_ROADS_KIND,
  decodeDayCounts,
  decodeDayHead,
  decodeDayNetwork,
  decodeDayPart,
  decodeDaySliceSteps,
  partPath,
  partsRecords,
  recordsHash,
  roadsPath,
  sliceAt,
  sliceRecords,
  wrapDay,
  type DayCounts,
  type DayHead,
  type DayMeta,
  type DayNetwork,
  type DayPart,
  type DaySlice,
} from './day';
import { decodeTiled, gunzip, readTiled } from './format';
import type { CoreLayoutMessage, SnapshotMessage, ToPage, ToWorker } from './protocol';

/**
 * Tiled region, phase B: the traffic's worker. It decodes the core (TASK-584: the page reads its
 * file and hands it over, so the worker opens no tile source of its own), builds the core runner, warms it up to the opening time and runs it at the page's speed, posting a
 * snapshot of the records about ten times a second (its arrays transferred). From the page it
 * takes only the core's file and the opening time (once), play, pause, the speed, a time to
 * pause at, a restart (a new runner warmed up to the opening time again) and requests for its
 * hash: never a tile, a view or the camera, so the traffic is the
 * same whatever the page loads or shows.
 *
 * TASK-587: a day's traffic (day.ts) comes as its network in the core's place. The worker then
 * replays the day: its time runs over the whole day and wraps at midnight, and it asks the page for
 * the slice files the time needs (`want`: the time's slice and the next), and takes the cars from
 * them. A seek reads the slice of its time and is there at once; while the time's slice is not in,
 * no snapshot goes out, and the time waits at the edge of a slice before the next is in.
 *
 * TASK-734: a day with parts by block comes as its head (day.ts) in the network's place, and the
 * page names the blocks in view (`view`). While the time's slice is not in whole, the worker asks
 * for the view's blocks' roads, the slice's counts and its parts in those blocks, and takes the
 * cars from them (the whole slice's on those blocks' roads, and the whole slice's counts); once
 * they are in, the whole network and then the whole slices as before. A hash waits for the whole
 * slice.
 */

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: ToPage, transfer: Transferable[] = []) =>
  scope.postMessage(message, transfer);

interface Traffic {
  readonly timeS: number;
  /** Whether the traffic at the time is there to draw (a day's slice in). */
  ready(): boolean;
  /** TASK-734: whether every car at the time is there (a day's slice in whole). */
  complete(): boolean;
  /** On by `seconds` at most, stopping at `untilS` (null: none); false once it stopped there or
   * at its end. */
  advance(seconds: number, untilS: number | null): boolean;
  /** To `timeS` (the morning's run: on when later, else a new run warmed up). */
  seek(timeS: number): void;
  restart(): void;
  counts(): { trips: number; departed: number; onRoad: number; done: number };
  records(): CoreRecords;
  hash(): number;
  slices(): SnapshotMessage['slices'];
}

/** The morning's run (the core runner), opening at `openS`. */
function liveTraffic(core: Core, openS: number): Traffic {
  let runner: CoreRunner = createCoreRunner(core);
  runner.warmUp(openS);
  const { dtS, startS, endS } = core.meta;
  /** Simulated seconds owed to the run (speed times wall time), stepped a core step at a time. */
  let owedS = 0;
  return {
    get timeS() {
      return runner.timeS;
    },
    ready: () => true,
    complete: () => true,
    advance(seconds, untilS) {
      owedS += seconds;
      const stepS = Math.floor(owedS / dtS) * dtS;
      if (stepS > 0) {
        runner.warmUp(Math.min(runner.timeS + stepS, untilS ?? Infinity, endS));
        owedS -= stepS;
      }
      const stopped =
        (untilS !== null && runner.timeS + 1e-8 >= untilS) || runner.timeS + 1e-8 >= endS;
      if (stopped) owedS = 0;
      return !stopped;
    },
    seek(timeS) {
      const toS = Math.min(Math.max(timeS, startS), endS);
      if (toS < runner.timeS) runner = createCoreRunner(core);
      runner.warmUp(toS);
      owedS = 0;
    },
    restart() {
      runner = createCoreRunner(core);
      runner.warmUp(openS);
      owedS = 0;
    },
    counts() {
      const m = runner.metrics();
      return { trips: m.trips, departed: m.departed, onRoad: m.onRoad, done: m.done };
    },
    records: () => runner.records(),
    hash: () => runner.hash(),
    slices: () => null,
  };
}

/** TASK-590: between two parts of a slice's decoding, room for the page's messages and the tick. */
const YIELD_MS = 15;

/** A day's replay (TASK-587) from clock time `openS`, its slices asked of the page. TASK-590: a
 * slice read ahead (the next) is decoded a part at a time between the ticks (some 12 ms at once),
 * not in one go (a third of a second at the morning's peak at a 15 % share, the snapshots
 * stopped meanwhile); the time's own slice at once (TASK-734: unless its parts show it meanwhile).
 * `taken` is told when a slice decoded so is in (and a part, its counts or roads). TASK-734: with
 * `head` (a day with parts), the whole network comes later (`file`), after the view's parts. */
function dayTraffic(
  meta: DayMeta,
  whole: DayNetwork | null,
  head: DayHead | null,
  openS: number,
  taken: () => void,
) {
  const { sliceS, slices: count, trips, departedBefore, doneBefore } = meta;
  let network = whole;
  let timeS = wrapDay(openS);
  const slices = new Map<number, { slice: DaySlice; cursor: Parameters<typeof sliceRecords>[3] }>();
  const asked = new Set<number>();
  const decoding = new Map<number, Generator<void, DaySlice>>();
  let working = false;
  let cached: (ReturnType<typeof sliceRecords> & { onRoad: number }) | null = null;
  const kOf = () => sliceAt(timeS, sliceS);

  // TASK-734: the parts (with a head): the roads read so far (the whole network's once in), the
  // blocks in view (the page's; none known yet: null), and slice `partsK`'s counts and parts.
  const store = head && createDayRoads(head.meta.roads, head.meta.edges);
  const roads = () => network ?? store!;
  let view: string[] | null = null;
  const roadsIn = new Set<string>();
  const files = new Set<string>();
  let partsK = -1;
  let counts: DayCounts | null = null;
  const parts = new Map<string, { part: DayPart; cursor: Parameters<typeof sliceRecords>[3] }>();
  /** Parts read before their block's roads. */
  const early = new Map<string, Parameters<typeof decodeDayPart>[0]>();
  /** The slice whose view's parts were all in (it stays shown while the view moves on). */
  let shownK = -1;
  let blocksK = -1;
  let blocksOf = new Set<string>();
  const inSlice = (k: number) => {
    if (blocksK !== k) [blocksK, blocksOf] = [k, head!.blocksOf(k)];
    return blocksOf;
  };
  function partsReady(k: number) {
    if (!head || partsK !== k || !counts || !view) return false;
    if (shownK !== k && view.every((b) => !inSlice(k).has(b) || parts.has(b))) shownK = k;
    return shownK === k;
  }
  const cursorOf = (n: number) => ({
    key: new Int32Array(n),
    road: new Int32Array(n),
    atS: -Infinity,
  });
  function putPart(path: string, file: Parameters<typeof decodeDayPart>[0]) {
    const part = decodeDayPart(file, roads());
    parts.set(part.block, { part, cursor: cursorOf(part.count) });
    early.delete(path);
  }

  /** Decodes slice `k`'s rest now. */
  function finish(k: number) {
    const steps = decoding.get(k)!;
    decoding.delete(k);
    for (;;) {
      const step = steps.next();
      if (step.done) return put(k, step.value);
    }
  }
  /** Some 12 ms of the slices' decoding, then again after `YIELD_MS`. */
  function work() {
    working = false;
    const until = performance.now() + 12;
    for (const [k, steps] of decoding) {
      while (performance.now() < until) {
        const step = steps.next();
        if (!step.done) continue;
        decoding.delete(k);
        put(k, step.value);
        taken();
        break;
      }
      if (performance.now() >= until) break;
    }
    if (decoding.size && !working) {
      working = true;
      setTimeout(work, YIELD_MS);
    }
  }
  function want() {
    const k = kOf();
    const wanted = [k, (k + 1) % count];
    for (const key of [...slices.keys()]) if (!wanted.includes(key)) slices.delete(key);
    for (const key of [...asked]) if (!wanted.includes(key)) asked.delete(key);
    for (const key of [...decoding.keys()]) if (!wanted.includes(key)) decoding.delete(key);
    if (decoding.has(k) && !partsReady(k)) finish(k);
    const paths: string[] = [];
    if (head) {
      // The parts are of the time's slice only, until it is in whole.
      if (partsK !== k || slices.has(k)) {
        for (const path of files) if (path.startsWith(`parts/${partsK}/`)) files.delete(path);
        early.clear();
        parts.clear();
        counts = null;
        partsK = k;
      }
      if (!slices.has(k) && view) {
        const blocks = view.filter((b) => inSlice(k).has(b));
        if (!network) for (const b of blocks) if (!roadsIn.has(b)) paths.push(roadsPath(b));
        if (!counts) paths.push(countsPath(k));
        for (const b of blocks) if (!parts.has(b)) paths.push(partPath(k, b));
      }
      // Everything else after the view's parts: the whole network, then the whole slices.
      if (!network && (partsReady(k) || slices.has(k))) paths.push('core.bin.gz');
    }
    const fresh = paths.filter((path) => !files.has(path));
    for (const path of fresh) files.add(path);
    const missing = network
      ? wanted.filter((key) => !slices.has(key) && !asked.has(key) && !decoding.has(key))
      : [];
    for (const key of missing) asked.add(key);
    if (missing.length || fresh.length) post({ type: 'want', slices: missing, files: fresh });
  }
  function put(k: number, slice: DaySlice) {
    asked.delete(k);
    const n = slice.count;
    slices.set(k, {
      slice,
      cursor: { key: new Int32Array(n), road: new Int32Array(n), atS: -Infinity },
    });
    cached = null;
    want();
  }
  function at() {
    if (cached) return cached;
    const k = kOf();
    const entry = slices.get(k);
    if (entry) {
      const r = sliceRecords(entry.slice, network!, timeS, entry.cursor);
      return (cached = { ...r, onRoad: r.count });
    }
    // TASK-734: the view's parts, and the whole slice's counts.
    return (cached = {
      ...partsRecords(parts.values(), roads(), timeS),
      ...countsAt(counts!, timeS - k * sliceS),
    });
  }
  const moveTo = (s: number) => {
    timeS = wrapDay(s);
    cached = null;
    want();
  };
  want();
  const traffic: Traffic & {
    readonly network: DayNetwork | null;
    take(k: number, steps: Generator<void, DaySlice>): void;
    file(path: string, file: Parameters<typeof decodeDayPart>[0]): void;
    setView(blocks: string[]): void;
  } = {
    get timeS() {
      return timeS;
    },
    ready: () => slices.has(kOf()) || partsReady(kOf()),
    complete: () => slices.has(kOf()),
    advance(seconds, untilS) {
      if (!traffic.ready()) return true;
      const toStop = untilS === null ? Infinity : wrapDay(untilS - timeS);
      if (toStop < 1e-8) return false;
      let runS = Math.min(seconds, toStop);
      // Not into a slice that is not in yet: the time waits at the edge of this one.
      const toEdge = (kOf() + 1) * sliceS - timeS;
      if (runS >= toEdge && !slices.has((kOf() + 1) % count)) runS = Math.max(0, toEdge - 1e-3);
      if (runS > 0) moveTo(timeS + runS);
      return runS < toStop - 1e-8;
    },
    seek: moveTo,
    restart: () => moveTo(openS),
    /** A slice the page read: the time's decoded at once (and `taken` told) unless its parts show
     * it, another a part at a time. */
    take(k, steps) {
      asked.delete(k);
      decoding.set(k, steps);
      if (k === kOf() && !partsReady(k)) {
        finish(k);
        taken();
      } else if (!working) {
        working = true;
        setTimeout(work, YIELD_MS);
      }
    },
    /** TASK-734: a file of the parts the page read (or the whole network). */
    get network() {
      return network;
    },
    file(path, file) {
      if (!files.has(path)) return;
      if (file.kind === DAY_NETWORK_KIND) network = decodeDayNetwork(file);
      else if (file.kind === DAY_ROADS_KIND) {
        if (!network) addDayRoads(store!, file);
        roadsIn.add((file.meta as { block: string }).block);
        for (const [p, f] of early)
          if (roadsIn.has((f.meta as { block: string }).block)) putPart(p, f);
      } else if (file.kind === DAY_COUNTS_KIND) {
        if ((file.meta as { slice: number }).slice === partsK) counts = decodeDayCounts(file);
      } else if (file.kind === DAY_PART_KIND) {
        const { slice, block } = file.meta as { slice: number; block: string };
        if (slice !== partsK) return;
        if (network || roadsIn.has(block)) putPart(path, file);
        else early.set(path, file);
      } else throw new Error(`${path}: ${file.kind}`);
      cached = null;
      want();
      if (traffic.ready()) taken();
    },
    /** TASK-734: the blocks in view, nearest first. */
    setView(blocks) {
      view = blocks;
      want();
      if (traffic.ready()) taken();
    },
    counts() {
      const k = kOf();
      const r = at();
      return {
        trips,
        departed: departedBefore[k]! + r.departed,
        onRoad: r.onRoad,
        done: doneBefore[k]! + r.done,
      };
    },
    records() {
      // Its arrays go to the page (transferred), so they are made again when asked again.
      const r = at();
      cached = null;
      return r;
    },
    hash: () => recordsHash(at()),
    slices() {
      let bytes = 0;
      for (const { slice: s } of slices.values())
        for (const a of [s.id, s.lagS, s.roadOffsets, s.roads, s.cum, s.keyOffsets, s.t, s.c])
          bytes += a.byteLength;
      return {
        loaded: [...slices.keys()].sort((a, b) => a - b),
        decodedMB: bytes / 1e6,
        parts: parts.size,
      };
    },
  };
  return traffic;
}

let traffic: Traffic | null = null;
let day: ReturnType<typeof dayTraffic> | null = null;
let playing = true;
let speed = 1;
let pauseAtS: number | null = null;
let lastMs = 0;
let seekId = 0;
/** TASK-587: a seek of the day's waiting for its slice; the snapshots name it once it is in. */
let seeking: number | null = null;
let started = false;
let readyFromMs = 0;
const pending: ToWorker[] = [];

function send() {
  const t = traffic!;
  if (!t.ready()) return;
  if (seeking !== null) {
    seekId = seeking;
    seeking = null;
  }
  const counts = t.counts();
  const records = t.records();
  const s: SnapshotMessage = {
    type: 'snapshot',
    timeS: t.timeS,
    playing,
    speed,
    ...counts,
    records,
    seek: seekId,
    slices: t.slices(),
  };
  post(s, [
    records.id.buffer,
    records.road.buffer,
    records.along.buffer,
    records.next.buffer,
    records.cell.buffer,
    records.waiting.buffer,
    records.delayS.buffer,
  ] as Transferable[]);
}

function handle(message: ToWorker) {
  if (!traffic) return void pending.push(message);
  switch (message.type) {
    case 'play':
      playing = true;
      lastMs = performance.now();
      break;
    case 'pause':
      playing = false;
      break;
    case 'speed':
      speed = message.speed;
      break;
    case 'pauseAt':
      pauseAtS = message.timeS;
      playing = traffic.advance(0, pauseAtS);
      lastMs = performance.now();
      break;
    case 'restart':
      traffic.restart();
      pauseAtS = null;
      lastMs = performance.now();
      break;
    case 'seek':
      traffic.seek(message.timeS);
      if (day) seeking = message.id;
      else seekId = message.id;
      pauseAtS = null;
      lastMs = performance.now();
      break;
    case 'slice': {
      const k = message.slice;
      void readTiled(new Uint8Array(message.file)).then(
        (file) => day!.take(k, decodeDaySliceSteps(file, day!.network!)),
        (error: unknown) => post({ type: 'error', message: `day/${k}.bin.gz: ${String(error)}` }),
      );
      return;
    }
    case 'file': {
      const { path } = message;
      void readTiled(new Uint8Array(message.file))
        .then((file) => day!.file(path, file))
        .catch((error: unknown) => post({ type: 'error', message: `${path}: ${String(error)}` }));
      return;
    }
    case 'view':
      day?.setView(message.blocks);
      return;
    case 'hash':
      if (!traffic.complete()) return void pending.push(message);
      post({ type: 'hash', id: message.id, hash: traffic.hash(), timeS: traffic.timeS });
      return;
    case 'init':
      return;
  }
  send();
}

function tick() {
  const now = performance.now();
  if (playing && !traffic!.advance((speed * Math.min(1000, now - lastMs)) / 1000, pauseAtS))
    playing = false;
  lastMs = now;
  if (pending.length && traffic!.ready()) for (const message of pending.splice(0)) handle(message);
  send();
}

function ready() {
  started = true;
  post({ type: 'ready', warmUpMs: performance.now() - readyFromMs, timeS: traffic!.timeS });
  lastMs = performance.now();
  for (const message of pending.splice(0)) handle(message);
  send();
  setInterval(tick, 100);
}

async function start(file: ArrayBuffer, fetchedMs: number, atS: number, view?: string[]) {
  const t0 = performance.now();
  const gz = new Uint8Array(file);
  const tiled = decodeTiled(await gunzip(gz));
  // TASK-734: a day with parts opens from its head; the whole network comes after.
  const head = tiled.kind === DAY_HEAD_KIND ? decodeDayHead(tiled) : null;
  const network = tiled.kind === DAY_NETWORK_KIND ? decodeDayNetwork(tiled) : null;
  const core = head || network ? null : decodeCore(tiled);
  const decodedMs = performance.now() - t0;
  const cells = head ?? network ?? core!;
  const dayMeta = head?.meta ?? network?.meta ?? null;
  const meta = dayMeta ?? core!.meta;
  const layout: CoreLayoutMessage = {
    type: 'core',
    bytes: gz.byteLength,
    fetchMs: fetchedMs,
    decodeMs: decodedMs,
    startS: meta.startS,
    endS: meta.endS,
    roadCount: head
      ? head.meta.roads
      : network
        ? network.roadFreeFlowS.length
        : core!.roadTo.length,
    cellCount: cells.hullOffsets.length - 1,
    trips: dayMeta ? dayMeta.trips : core!.trips.count,
    neighbourOffsets: cells.neighbourOffsets.slice(),
    neighbours: cells.neighbours.slice(),
    hullOffsets: cells.hullOffsets.slice(),
    hullXy: cells.hullXy.slice(),
    day: dayMeta && { sliceS: dayMeta.sliceS, slices: dayMeta.slices },
  };
  post(layout);
  readyFromMs = performance.now();
  if (dayMeta) {
    // TASK-587: the opening time is the clock's (the window is the day); its slice opens it.
    traffic = day = dayTraffic(dayMeta, network, head, atS, () => {
      if (!started && day!.ready()) ready();
      else if (started) send();
    });
    if (head && view) day.setView(view);
    return;
  }
  // TASK-577: an opening time outside the run's window (the day clock's, `&day`) opens at its start.
  const { startS, endS } = core!.meta;
  traffic = liveTraffic(core!, atS > startS && atS < endS ? atS : startS);
  ready();
}

scope.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === 'init')
    start(message.core, message.fetchMs, message.atS, message.view).catch((error: unknown) =>
      post({ type: 'error', message: String(error) }),
    );
  else handle(message);
};
