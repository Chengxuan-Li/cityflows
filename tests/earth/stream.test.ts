import { describe, expect, it } from 'vitest';
import {
  frameOf,
  tileAt,
  tileKey,
  type BuildReply,
  type BuildRequest,
  type Camera,
  type Rules,
  type StreamChange,
  type TileBuilt,
  type TileFeatures,
  type TileId,
} from '../../src/earth/contract';
import { createStream, type StreamTuning } from '../../src/earth/stream';
import { tilesAround, tilesForView } from '../../src/earth/stream/view';

const FREIBURG: Camera = {
  lon: 7.8494,
  lat: 47.9959,
  zoom: 16,
  bearingDeg: 0,
  pitchDeg: 50,
  widthPx: 1280,
  heightPx: 800,
  minZoom: 14,
};
const rules = (version: string): Rules => ({
  version,
  name: version,
  defaultHeightM: 10,
  roofShape: 'flat',
  roofPitchDeg: 0,
  roofColours: [],
  wallColours: [],
});

/** A build worker in the same thread: each job takes `ms`, a tile's bytes are `bytes`. */
class FakeWorker {
  onmessage: ((e: MessageEvent<BuildReply>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  private queue: Extract<BuildRequest, { type: 'build' }>[] = [];
  private running = false;
  static built: { key: string; rules: string }[] = [];
  static cancelled = 0;
  constructor(
    private readonly ms: number,
    private readonly bytes: number,
  ) {}
  postMessage(m: BuildRequest) {
    if (m.type === 'cancel') {
      const n = this.queue.length;
      this.queue = this.queue.filter((q) => q.job !== m.job);
      if (this.queue.length < n) FakeWorker.cancelled++;
      return;
    }
    this.queue.push(m);
    this.next();
  }
  terminate() {
    this.queue = [];
  }
  private next() {
    if (this.running || !this.queue.length) return;
    this.running = true;
    setTimeout(() => {
      this.running = false;
      const job = this.queue.shift();
      if (job) {
        const ids = job.features.features.map((f) => (f as { ref?: string }).ref ?? '');
        const built: TileBuilt = {
          tile: job.features.tile,
          frame: job.features.frame,
          rules: job.rules.version,
          meshes: [],
          ids,
          drawn: new Uint32Array(ids.map(() => job.rules.version.length)),
          bytes: this.bytes,
          transfer: [],
        };
        FakeWorker.built.push({ key: tileKey(job.features.tile), rules: job.rules.version });
        this.onmessage?.({
          data: { type: 'built', job: job.job, built, ms: this.ms },
        } as MessageEvent<BuildReply>);
      }
      this.next();
    }, this.ms);
  }
}

interface Fetcher {
  fetchTile: (z: 14, x: number, y: number, signal?: AbortSignal) => Promise<TileFeatures>;
  asked: string[];
  aborted: string[];
  failOnce: Set<string>;
}
function fetcher(ms = 3): Fetcher {
  const f: Fetcher = {
    asked: [],
    aborted: [],
    failOnce: new Set(),
    fetchTile: (z, x, y, signal) => {
      const tile: TileId = { z, x, y };
      const key = tileKey(tile);
      f.asked.push(key);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => {
          if (f.failOnce.delete(key)) return reject(new Error('503'));
          resolve({
            tile,
            frame: frameOf(tile),
            features: [
              { kind: 'area', class: 'building', ref: `b-${key}`, rings: [] },
            ] as TileFeatures['features'],
            source: 'overture',
            release: 'test',
          });
        }, ms);
        signal?.addEventListener('abort', () => {
          clearTimeout(t);
          f.aborted.push(key);
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    },
  };
  return f;
}

function setup(
  tuning: StreamTuning & { maxBytes?: number; buildMs?: number; bytes?: number } = {},
) {
  const f = fetcher();
  const changes: StreamChange[] = [];
  const stream = createStream({
    fetchTile: f.fetchTile,
    newWorker: () => new FakeWorker(tuning.buildMs ?? 2, tuning.bytes ?? 1000) as unknown as Worker,
    rules: rules('a'),
    maxBytes: tuning.maxBytes ?? 1e9,
    workers: 2,
    retryMs: [20, 40],
    ...tuning,
  });
  stream.onChange = (c) => changes.push(c);
  return { f, stream, changes };
}

async function until(test: () => boolean, ms = 5000, show?: () => unknown) {
  const t0 = Date.now();
  while (!test()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out ${show ? JSON.stringify(show()) : ''}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('tilesForView', () => {
  it('lists the tile under the view first among the near ones, the view before the margin', () => {
    const list = tilesForView({ ...FREIBURG, pitchDeg: 0 });
    expect(list.length).toBeGreaterThan(0);
    const centre = tileKey(tileAt(FREIBURG.lon, FREIBURG.lat));
    expect(list.map((w) => w.key)).toContain(centre);
    const firstMargin = list.findIndex((w) => !w.inView);
    expect(list.slice(firstMargin).every((w) => !w.inView)).toBe(true);
    for (let i = 1; i < firstMargin; i++)
      expect(list[i]!.distM).toBeGreaterThanOrEqual(list[i - 1]!.distM);
  });
  it('sees farther when the camera tilts, and nothing below the least zoom', () => {
    const flat = tilesForView({ ...FREIBURG, pitchDeg: 0 }).filter((w) => w.inView).length;
    const tilted = tilesForView({ ...FREIBURG, pitchDeg: 70 }).filter((w) => w.inView).length;
    expect(tilted).toBeGreaterThan(flat);
    expect(tilesForView({ ...FREIBURG, zoom: 10 })).toEqual([]);
    expect(tilesAround({ ...FREIBURG, zoom: 10 }, { farthestM: 4000 }).length).toBeGreaterThan(0);
  });
});

describe('createStream', () => {
  it('loads the view nearest first and reports it full', async () => {
    const { stream, changes, f } = setup();
    stream.setView(FREIBURG);
    await until(
      () =>
        changes.length > 0 &&
        changes.at(-1)!.pending === 0 &&
        stream.stats().shown >= stream.stats().inView,
    );
    const order = tilesForView(FREIBURG).filter((w) => w.inView);
    expect(f.asked[0]).toBe(order[0]!.key);
    const added = changes.flatMap((c) => c.added).map((b) => tileKey(b.tile));
    expect(new Set(added).size).toBe(added.length); // each once
    expect(added).toEqual(expect.arrayContaining(order.map((w) => w.key)));
    stream.dispose();
  });

  it('stops fetches for a view that was left', async () => {
    const { stream, f } = setup();
    stream.setView(FREIBURG);
    await until(() => f.asked.length > 0);
    stream.setView({ ...FREIBURG, lon: FREIBURG.lon + 1 });
    await until(() => f.aborted.length > 0);
    expect(f.aborted.length).toBeGreaterThan(0);
    stream.dispose();
  });

  it('rebuilds for new rules without dropping what is drawn, and the last rules win', async () => {
    const { stream, changes } = setup({ buildMs: 4 });
    stream.setView(FREIBURG);
    await until(
      () => stream.stats().shown === stream.stats().wanted && stream.stats().building === 0,
    );
    const shown = stream.stats().shown;
    await new Promise((r) => setTimeout(r, 20)); // the last report of the first load
    changes.length = 0;
    stream.setRules(rules('bb'));
    await new Promise((r) => setTimeout(r, 6));
    stream.setRules(rules('ccc'));
    await until(() => {
      const last = new Map<string, string>();
      for (const c of changes) for (const b of c.rebuilt) last.set(tileKey(b.tile), b.rules);
      return last.size === shown && [...last.values()].every((v) => v === 'ccc');
    });
    expect(changes.flatMap((c) => c.dropped)).toEqual([]);
    expect(changes.flatMap((c) => c.added)).toEqual([]);
    expect(changes.reduce((n, c) => n + c.buildingsChanged, 0)).toBeGreaterThanOrEqual(shown);
    stream.dispose();
  });

  it('keeps under its memory, never dropping a tile in view', async () => {
    const inView = tilesForView(FREIBURG).filter((w) => w.inView).length;
    const { stream, changes } = setup({ maxBytes: (inView + 2) * 1000, bytes: 1000 });
    stream.setView(FREIBURG);
    await until(
      () =>
        stream.stats().pending === 0 &&
        stream.stats().fetching === 0 &&
        stream.stats().building === 0,
      5000,
      () => stream.stats(),
    );
    expect(stream.stats().bytes).toBeLessThanOrEqual((inView + 2) * 1000);
    const moved = { ...FREIBURG, lon: FREIBURG.lon + 0.03 };
    stream.setView(moved);
    await until(
      () =>
        stream.stats().pending === 0 &&
        stream.stats().fetching === 0 &&
        stream.stats().building === 0,
    );
    expect(stream.stats().bytes).toBeLessThanOrEqual((inView + 2) * 1000);
    const nowInView = new Set(
      tilesForView(moved)
        .filter((w) => w.inView)
        .map((w) => w.key),
    );
    const dropped = changes.flatMap((c) => c.dropped).map(tileKey);
    expect(dropped.length).toBeGreaterThan(0);
    expect(dropped.filter((k) => nowInView.has(k))).toEqual([]);
    stream.dispose();
  });

  it('reports a tile that failed and tries it again', async () => {
    const { stream, changes, f } = setup();
    const first = tilesForView(FREIBURG)[0]!.key;
    f.failOnce.add(first);
    stream.setView(FREIBURG);
    await until(() => changes.some((c) => c.failed.some((x) => tileKey(x.tile) === first)));
    await until(() => changes.some((c) => c.added.some((b) => tileKey(b.tile) === first)));
    expect(f.asked.filter((k) => k === first).length).toBe(2);
    stream.dispose();
  });

  it('loads a destination during the flight, before the view gets there', async () => {
    const { stream, changes, f } = setup();
    stream.setView({ ...FREIBURG, zoom: 5, minZoom: 14 });
    stream.prepare(FREIBURG);
    await until(() => changes.flatMap((c) => c.added).length >= 4);
    const there = new Set(tilesAround(FREIBURG).map((w) => w.key));
    expect(changes.flatMap((c) => c.added).every((b) => there.has(tileKey(b.tile)))).toBe(true);
    // The flight ends: what was loaded stays, and nothing is fetched again.
    const asked = f.asked.length;
    stream.prepare(null);
    stream.setView(FREIBURG);
    await until(() => stream.stats().pending === 0);
    expect(changes.flatMap((c) => c.dropped)).toEqual([]);
    const inView = tilesForView(FREIBURG)
      .filter((w) => w.inView)
      .map((w) => w.key);
    expect(f.asked.slice(asked).filter((k) => inView.includes(k))).toEqual([]);
    stream.dispose();
  });
});
