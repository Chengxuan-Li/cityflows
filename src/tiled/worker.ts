/// <reference lib="webworker" />
import { decodeCore, type Core } from './core';
import { createCoreRunner, type CoreRunner } from './core-run';
import { readTiled } from './format';
import type { CoreLayoutMessage, SnapshotMessage, ToPage, ToWorker } from './protocol';
import { openSource } from './release';

/**
 * Tiled region, phase B: the traffic's worker. It fetches and decodes the core itself, builds the
 * core runner, warms it up to the opening time and runs it at the page's speed, posting a
 * snapshot of the records about ten times a second (its arrays transferred). From the page it
 * takes only where the core is and the opening time (once), play, pause, the speed, a time to
 * pause at, a restart (a new runner warmed up to the opening time again) and requests for its
 * hash: never a tile, a view or the camera, so the traffic is the
 * same whatever the page loads or shows.
 */

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: ToPage, transfer: Transferable[] = []) =>
  scope.postMessage(message, transfer);

let runner: CoreRunner | null = null;
let core: Core | null = null;
let openS = 0;
let playing = true;
let speed = 1;
let pauseAtS = Infinity;
/** Simulated seconds owed to the run (speed times wall time), stepped a core step at a time. */
let owedS = 0;
let lastMs = 0;
let dtS = 0.1;
let endS = Infinity;
let startS = 0;
let seekId = 0;
const pending: ToWorker[] = [];

function snapshot(): SnapshotMessage {
  const r = runner!;
  const records = r.records();
  const m = r.metrics();
  return {
    type: 'snapshot',
    timeS: r.timeS,
    playing,
    speed,
    trips: m.trips,
    departed: m.departed,
    onRoad: m.onRoad,
    done: m.done,
    records,
    seek: seekId,
  };
}

function send() {
  const s = snapshot();
  const { records } = s;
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
  if (!runner) return void pending.push(message);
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
      if (runner.timeS + 1e-8 >= pauseAtS) playing = false;
      else playing = true;
      lastMs = performance.now();
      break;
    case 'restart':
      runner = createCoreRunner(core!);
      runner.warmUp(openS);
      pauseAtS = Infinity;
      owedS = 0;
      lastMs = performance.now();
      break;
    case 'seek': {
      const toS = Math.min(Math.max(message.timeS, startS), endS);
      if (toS < runner.timeS) runner = createCoreRunner(core!);
      runner.warmUp(toS);
      seekId = message.id;
      pauseAtS = Infinity;
      owedS = 0;
      lastMs = performance.now();
      break;
    }
    case 'hash':
      post({ type: 'hash', id: message.id, hash: runner.hash(), timeS: runner.timeS });
      return;
    case 'init':
      return;
  }
  send();
}

function tick() {
  const r = runner!;
  const now = performance.now();
  if (playing) {
    owedS += (speed * Math.min(1000, now - lastMs)) / 1000;
    const stepS = Math.floor(owedS / dtS) * dtS;
    if (stepS > 0) {
      const toS = Math.min(r.timeS + stepS, pauseAtS, endS);
      r.warmUp(toS);
      owedS -= stepS;
      if (r.timeS + 1e-8 >= pauseAtS || r.timeS + 1e-8 >= endS) {
        playing = false;
        owedS = 0;
      }
    }
  }
  lastMs = now;
  send();
}

async function start(base: string, atS: number) {
  const t0 = performance.now();
  // From a place's folder or a release's traffic (release.ts).
  const gz = await (await openSource(base)).bytes('core.bin.gz');
  const fetchedMs = performance.now() - t0;
  core = decodeCore(await readTiled(gz));
  const decodedMs = performance.now() - t0 - fetchedMs;
  runner = createCoreRunner(core);
  dtS = core.meta.dtS;
  endS = core.meta.endS;
  startS = core.meta.startS;
  const layout: CoreLayoutMessage = {
    type: 'core',
    bytes: gz.byteLength,
    fetchMs: fetchedMs,
    decodeMs: decodedMs,
    startS: core.meta.startS,
    endS: core.meta.endS,
    roadCount: core.roadTo.length,
    cellCount: core.cellLaneM.length,
    trips: core.trips.count,
    neighbourOffsets: core.neighbourOffsets.slice(),
    neighbours: core.neighbours.slice(),
    hullOffsets: core.hullOffsets.slice(),
    hullXy: core.hullXy.slice(),
  };
  post(layout);
  const t1 = performance.now();
  // TASK-577: an opening time outside the run's window (the day clock's, `&day`) opens at its start.
  openS = atS > startS && atS < endS ? atS : startS;
  runner.warmUp(openS);
  post({ type: 'ready', warmUpMs: performance.now() - t1, timeS: runner.timeS });
  lastMs = performance.now();
  for (const message of pending.splice(0)) handle(message);
  send();
  setInterval(tick, 100);
}

scope.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === 'init')
    start(message.base, message.atS).catch((error: unknown) =>
      post({ type: 'error', message: String(error) }),
    );
  else handle(message);
};
