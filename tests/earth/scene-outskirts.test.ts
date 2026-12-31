import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tileKey, type TileId } from '../../src/earth/contract';
import type { PlainRequest } from '../../src/earth/scene/plain.worker';
import { Outskirts } from '../../src/earth/scene/outskirts';
import { firstVisual } from '../../src/render/lighting';

/** A worker that answers when it is told to. */
class FakeWorker {
  static all: FakeWorker[] = [];
  readonly asked: PlainRequest[] = [];
  ended = false;
  private readonly heard: Record<string, (event: unknown) => void> = {};
  constructor() {
    FakeWorker.all.push(this);
  }
  addEventListener(kind: string, heard: (event: unknown) => void) {
    this.heard[kind] = heard;
  }
  postMessage(request: PlainRequest) {
    this.asked.push(request);
  }
  terminate() {
    this.ended = true;
  }
  build(bytes = 1e6) {
    const { tile, version, fine } = this.asked.at(-1)!;
    const made = { tile, bytes };
    const frame = { lon: 0, lat: 0 };
    this.heard.message!({ data: { type: 'built', made, frame, ms: [0, 0], version, fine } });
  }
  fail() {
    const { tile } = this.asked.at(-1)!;
    this.heard.message!({ data: { type: 'failed', tile, error: 'offline' } });
  }
  die() {
    this.heard.error!({ message: 'no script' });
  }
}
const running = () => FakeWorker.all.filter(({ ended }) => !ended);
const askedInAll = () => FakeWorker.all.reduce((sum, { asked }) => sum + asked.length, 0);
/** Lets the workers build all they are asked for. */
function buildAll(bytes?: number) {
  const done = new Map<FakeWorker, number>();
  for (let any = true; any;) {
    any = false;
    for (const worker of running())
      if (worker.asked.length > (done.get(worker) ?? 0)) {
        any = true;
        done.set(worker, worker.asked.length);
        worker.build(bytes);
      }
  }
}
const town = (n: number, tiles = 15) =>
  Array.from({ length: tiles }, (_, i): TileId => ({ z: 14, x: 1000 * n + i, y: 5000 }));

describe('the tiles of the plain town', () => {
  beforeEach(() => {
    FakeWorker.all = [];
    vi.stubGlobal('Worker', FakeWorker);
  });

  it('are planted anew for another season, not for another hour or weather', () => {
    const outskirts = new Outskirts(2, () => 600e6);
    outskirts.want(town(1), undefined, undefined, firstVisual);
    buildAll();
    const first = askedInAll();
    outskirts.want(town(1), undefined, undefined, {
      ...firstVisual,
      mode: 'night',
      weather: 'rain',
    });
    expect(askedInAll()).toBe(first);
    outskirts.want(town(1), undefined, undefined, { ...firstVisual, foliageSeason: 'winter' });
    expect(outskirts.tiles.size).toBe(15);
    buildAll();
    expect(askedInAll()).toBe(2 * first);
    expect(town(1).every(outskirts.stands)).toBe(true);
  });

  it('have what stands on the roofs once the visitor is near, and keep it', () => {
    const outskirts = new Outskirts(1, () => 600e6);
    const tiles = town(1, 3);
    const wantFine = (fine: TileId[]) =>
      outskirts.want(tiles, undefined, undefined, undefined, fine);
    const asked = () => FakeWorker.all[0]!.asked.map(({ tile, fine }) => [tile.x, fine]);
    wantFine([tiles[0]!]);
    buildAll();
    const first = tiles.map(({ x }, i) => [x, i === 0]);
    expect(asked()).toEqual(first);
    wantFine([tiles[1]!]);
    expect(tiles.every(outskirts.stands)).toBe(true);
    FakeWorker.all[0]!.build();
    expect(asked()).toEqual([...first, [tiles[1]!.x, true]]);
    wantFine([tiles[0]!]);
    expect(asked()).toHaveLength(4);
  });

  it('all stand in every town of a journey, the towns before going for them', () => {
    const outskirts = new Outskirts(4, () => 600e6);
    for (const n of [1, 2, 3, 4]) {
      // Only what is asked from now on is still to be built.
      for (const worker of running()) worker.asked.length = 0;
      outskirts.want(town(n));
      buildAll(19e6);
      expect(town(n).filter((tile) => outskirts.tiles.has(tileKey(tile)))).toHaveLength(15);
      expect(outskirts.report().MB).toBeLessThanOrEqual(600);
    }
  });

  it('stand nearest first where there is no room for all, and none is built over and over', () => {
    const outskirts = new Outskirts(1, () => 100e6);
    outskirts.want(town(1));
    buildAll(19e6);
    expect(town(1).map(outskirts.stands)).toEqual(town(1).map((_, i) => i < 5));
    expect(askedInAll()).toBe(6);
    outskirts.want(town(1));
    expect(askedInAll()).toBe(6);
  });

  it('come from a new worker where one ended', () => {
    const outskirts = new Outskirts(1, () => 600e6);
    outskirts.want(town(1, 3));
    running()[0]!.die();
    expect(running()).toHaveLength(1);
    buildAll();
    expect(town(1, 3).every(outskirts.stands)).toBe(true);
    expect(outskirts.broken).toBeUndefined();
  });

  it('are given up where no worker can run', () => {
    const outskirts = new Outskirts(2, () => 600e6);
    const told = vi.fn();
    outskirts.onChange = told;
    for (let i = 0; i < 9 && !outskirts.broken; i++) running()[0]!.die();
    expect(outskirts.broken).toBe('no script');
    expect(told).toHaveBeenCalled();
    expect(FakeWorker.all.length).toBeLessThan(7);
  });

  it('are asked for once more as they fail, and again as the visitor comes back', () => {
    const outskirts = new Outskirts(1, () => 600e6);
    const [worker] = FakeWorker.all as [FakeWorker];
    outskirts.want(town(1, 1));
    worker.build();
    outskirts.want(town(2, 1));
    worker.fail();
    expect(outskirts.settled(town(2, 1)[0]!)).toBe(false);
    worker.fail();
    expect(outskirts.settled(town(2, 1)[0]!)).toBe(true);
    expect([...outskirts.failed.keys()]).toEqual([tileKey(town(2, 1)[0]!)]);
    const before = worker.asked.length;
    outskirts.want(town(1, 1));
    outskirts.want(town(2, 1));
    expect(worker.asked).toHaveLength(before + 1);
    worker.fail();
    worker.fail();
    outskirts.retry();
    worker.build();
    expect(outskirts.stands(town(2, 1)[0]!)).toBe(true);
  });

  it('go, and what is being built with them, when the visitor leaves', () => {
    const outskirts = new Outskirts(2, () => 600e6);
    outskirts.want(town(1, 3));
    const busy = running();
    busy[0]!.build();
    outskirts.clear();
    expect(outskirts.report()).toMatchObject({ tiles: 0, wanted: 0, MB: 0 });
    expect(busy.every(({ ended }) => ended)).toBe(true);
    outskirts.close();
    expect(running()).toHaveLength(0);
  });
});
