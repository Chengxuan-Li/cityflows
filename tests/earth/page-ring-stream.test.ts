import { describe, expect, it, vi } from 'vitest';
import {
  frameOf,
  tileKey,
  type BuildReply,
  type BuildRequest,
  type Camera,
  type Detail,
  type Rules,
  type StreamChange,
  type TileBuilt,
  type TileFeatures,
  type TileId,
} from '../../src/earth/contract';
import { distanceTo, tilesInView } from '../../src/earth/page/footprint';
import { RingStream } from '../../src/earth/page/ring-stream';

const rules = (version: string) => ({ version }) as Rules;
const camera = (more: Partial<Camera> = {}): Camera => ({
  lon: 7.8522,
  lat: 47.9959,
  zoom: 14.4,
  bearingDeg: 0,
  pitchDeg: 0,
  widthPx: 1000,
  heightPx: 800,
  minZoom: 13.5,
  ...more,
});
const built = (tile: TileId, version: string, detail?: Detail): TileBuilt => ({
  detail,
  tile,
  frame: frameOf(tile),
  rules: version,
  meshes: [],
  ids: ['a', 'b'],
  // `a` is mapped whole: the rules do not change it.
  drawn: new Uint32Array([detail === 'light' ? 9 : 1, version.length]),
  bytes: 100,
  transfer: [],
});
const far = (distanceM: number): Detail => (distanceM > 300 ? 'light' : 'town');
const tileOf = (key: string): TileId => {
  const [, x, y] = key.split('/').map(Number);
  return { z: 14, x: x!, y: y! };
};
/** The tiles asked for, and their levels. */
const levels = (asked: BuildRequest[]) =>
  asked.flatMap((request) =>
    request.type === 'build'
      ? [[tileKey(request.features.tile), request.options?.detail] as const]
      : [],
  );
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

const featuresAt = (tile: TileId, buildings: number): TileFeatures => ({
  tile,
  frame: frameOf(tile),
  features: Array.from({ length: buildings }, (_, i) => ({
    kind: 'area',
    class: 'building',
    rings: [],
    ref: `${i}`,
  })),
  source: 'overture',
  release: 'test',
});

/** A stream with workers that answer when told to. */
function setUp({
  maxBytes = 1e9,
  workers = 1,
  detailOf,
  hold,
  heedsDetail = true,
  late,
  stays,
}: {
  stays?: boolean;
  /** With quick first answers, that lack so many of a tile's three buildings. */
  late?: number;
  maxBytes?: number;
  workers?: number;
  detailOf?: (distanceM: number) => Detail;
  hold?: () => boolean;
  heedsDetail?: boolean;
} = {}) {
  const asked: BuildRequest[] = [];
  const made: { onerror?: (event: { message: string }) => void }[] = [];
  /** Workers whose script did not load: they hear nothing. */
  const dead = new Set<object>();
  const die = (one = made.at(-1)!) => {
    dead.add(one);
    one.onerror?.({ message: 'no script' });
  };
  const waiting: { by: object; reply: (answer: BuildReply) => void; request: BuildRequest }[] = [];
  let ended = 0;
  const fetchTile = vi.fn((z: 14, x: number, y: number): Promise<TileFeatures> =>
    Promise.resolve(featuresAt({ z, x, y }, 3)),
  );
  const fetchTileFirst = vi.fn((z: 14, x: number, y: number) =>
    Promise.resolve({ ...featuresAt({ z, x, y }, 3 - late!), partial: true }),
  );
  const stream = new RingStream(
    {
      fetchTile,
      newWorker: () => {
        const worker = {
          onmessage: undefined as ((event: { data: BuildReply }) => void) | undefined,
          onerror: undefined as ((event: { message: string }) => void) | undefined,
          postMessage(request: BuildRequest) {
            if (dead.has(worker)) return;
            asked.push(request);
            if (request.type === 'build')
              waiting.push({ by: worker, request, reply: (data) => worker.onmessage?.({ data }) });
          },
          terminate: () => void ended++,
        };
        made.push(worker);
        return worker as unknown as Worker;
      },
      rules: rules('r'),
      maxBytes,
      detailOf,
      hold,
      stays,
      ...(late !== undefined && { fetchTileFirst }),
    },
    workers,
  );
  const changes: StreamChange[] = [];
  stream.onChange = (change) => changes.push(change);
  /** Answers the build that has waited longest. */
  const answer = async () => {
    const { request, reply } = waiting.shift()!;
    if (request.type === 'build')
      reply({
        type: 'built',
        job: request.job,
        built: built(
          request.features.tile,
          request.rules.version,
          heedsDetail ? request.options?.detail : undefined,
        ),
        ms: 1,
      });
    await turn();
  };
  const all = async () => {
    for (await turn(); waiting.length;) await answer();
  };
  const builds = () =>
    asked.flatMap((request) => (request.type === 'build' ? [tileKey(request.features.tile)] : []));
  const list = (key: 'added' | 'rebuilt') =>
    changes.flatMap((change) => change[key].map(({ tile }) => tileKey(tile)));
  const dropped = () => changes.flatMap((change) => change.dropped.map(tileKey));
  return {
    stream,
    fetchTile,
    fetchTileFirst,
    asked,
    changes,
    answer,
    all,
    builds,
    list,
    dropped,
    waiting,
    ended: () => ended,
    made,
    die,
  };
}

describe('the ring stream', () => {
  it('loads the view from the middle outwards, and says when it is full', async () => {
    const { stream, all, builds, list, changes } = setUp();
    const order = tilesInView(camera()).map(tileKey);
    expect(order.length).toBeGreaterThan(4);
    stream.setView(camera());
    expect(changes).toEqual([]);
    await all();
    expect(builds()).toEqual(order);
    expect(list('added')).toEqual(order);
    expect(changes.map(({ pending }) => pending)).toEqual(
      order.map((_, i) => order.length - i).concat(0),
    );
  });

  it('drops what leaves the view, once, and gives its job up', async () => {
    const { stream, all, asked, list, dropped } = setUp();
    stream.setView(camera());
    await all();
    const before = list('added');
    stream.setView(camera({ lon: 9 }));
    await turn();
    expect(dropped().sort()).toEqual(before.sort());
    // The one that is being built for the new place is not wanted any more either.
    stream.setView(camera({ zoom: 5 }));
    await all();
    expect(asked.at(-1)?.type).toBe('cancel');
    expect(list('added')).toHaveLength(before.length);
    expect(dropped()).toHaveLength(before.length);
    expect(stream.bytes).toBe(0);
  });

  it('keeps to the limit of bytes: the nearest tiles stay, and the rest is not asked for again', async () => {
    const { stream, all, builds, list, dropped } = setUp({ maxBytes: 250 });
    stream.setView(camera());
    await all();
    const order = tilesInView(camera()).map(tileKey);
    const shown = list('added').filter((key) => !dropped().includes(key));
    expect(shown).toEqual(order.slice(0, 2));
    expect(stream.bytes).toBeLessThanOrEqual(250);
    const count = builds().length;
    for (let i = 0; i < 3; i++) stream.setView(camera());
    await all();
    expect(builds()).toHaveLength(count);
  });

  it('builds again for new rules from the middle outwards, without fetching', async () => {
    const { stream, all, builds, fetchTile, list, changes } = setUp();
    stream.setView(camera());
    await all();
    const order = tilesInView(camera()).map(tileKey);
    const fetched = fetchTile.mock.calls.length;
    changes.length = 0;
    stream.setRules(rules('other'));
    expect(changes).toEqual([]);
    await all();
    expect(builds().slice(order.length)).toEqual(order);
    expect(list('rebuilt')).toEqual(order);
    expect(list('added')).toEqual([]);
    expect(fetchTile).toHaveBeenCalledTimes(fetched);
    const changed = changes.reduce((sum, { buildingsChanged }) => sum + buildingsChanged, 0);
    expect(changed).toBe(order.length);
  });

  it('ends with the last rules when they change while it builds', async () => {
    const { stream, all, answer, changes } = setUp({ workers: 2 });
    stream.setView(camera());
    await turn();
    stream.setRules(rules('two'));
    await answer();
    stream.setRules(rules('three3'));
    await all();
    const last = new Map<string, string>();
    for (const { added, rebuilt } of changes)
      for (const tile of [...added, ...rebuilt]) last.set(tileKey(tile.tile), tile.rules);
    expect([...last.values()]).toEqual(tilesInView(camera()).map(() => 'three3'));
  });

  it('reports a tile that fails and tries it again later, not at once', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const { stream, all, fetchTile, changes, list } = setUp();
    fetchTile.mockRejectedValueOnce(new Error('503'));
    stream.setView(camera());
    await all();
    const [first] = tilesInView(camera());
    expect(changes.flatMap(({ failed }) => failed)).toEqual([{ tile: first, error: '503' }]);
    expect(changes.at(-1)!.pending).toBe(0);
    const count = fetchTile.mock.calls.length;
    stream.setView(camera());
    await all();
    expect(fetchTile).toHaveBeenCalledTimes(count);
    now.mockReturnValue(5000);
    stream.setView(camera());
    await all();
    expect(list('added')).toContain(tileKey(first!));
    now.mockRestore();
  });

  it('replaces a build worker whose script did not load', async () => {
    const { stream, all, die, changes, list, made } = setUp();
    // Before any tile is there, as it happens on a page.
    die();
    stream.setView(camera());
    await all();
    expect(made).toHaveLength(2);
    expect(list('added')).toEqual(tilesInView(camera()).map(tileKey));
    expect(changes.at(-1)!.pending).toBe(0);
    // With a job: that tile fails, and the next has a new one again.
    stream.setView(camera({ lon: 9 }));
    await turn();
    die();
    await all();
    expect(changes.flatMap(({ failed }) => failed)).toHaveLength(1);
    expect(made).toHaveLength(3);
    expect(changes.at(-1)!.pending).toBe(0);
  });

  it('gives a tile up after some failures, until it is asked to try again', async () => {
    let time = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => time);
    const { stream, all, fetchTile, changes, list } = setUp();
    const [first] = tilesInView(camera());
    const good = fetchTile.getMockImplementation()!;
    fetchTile.mockImplementation((z, x, y) =>
      x === first!.x && y === first!.y ? Promise.reject(new Error('404')) : good(z, x, y),
    );
    const waits: number[] = [];
    stream.setView(camera());
    await all();
    for (let next; (next = stream.failing.nextMs) !== undefined;) {
      waits.push(next);
      time += next;
      stream.setView(camera());
      await all();
    }
    expect(waits).toEqual([4000, 8000]);
    expect(stream.failing).toEqual({ givenUp: 1, nextMs: undefined });
    expect(changes.at(-1)!.pending).toBe(0);
    const count = fetchTile.mock.calls.length;
    time += 1e9;
    stream.setView(camera());
    await all();
    expect(fetchTile).toHaveBeenCalledTimes(count);
    fetchTile.mockImplementation(good);
    stream.retry();
    await all();
    expect(list('added')).toContain(tileKey(first!));
    expect(stream.failing).toEqual({ givenUp: 0, nextMs: undefined });
    now.mockRestore();
  });

  it('builds far tiles lighter, and again when they come near, without a change of the rules', async () => {
    const { stream, all, asked, changes } = setUp({ detailOf: far });
    stream.setView(camera());
    await all();
    // The last level each tile was asked for.
    const first = new Map(levels(asked));
    expect([...first.values()]).toContain('town');
    for (const [key, detail] of first)
      expect(detail, key).toBe(far(distanceTo(tileOf(key), camera())));
    const light = [...first].filter(([, detail]) => detail === 'light').map(([key]) => key);
    expect(light.length).toBeGreaterThan(0);
    changes.length = 0;
    stream.setView(camera({ lon: 7.87 }));
    await all();
    const rebuilt = changes.flatMap((change) => change.rebuilt);
    expect(rebuilt.map(({ tile }) => tileKey(tile)).some((key) => light.includes(key))).toBe(true);
    expect(changes.reduce((sum, { buildingsChanged }) => sum + buildingsChanged, 0)).toBe(0);
  });

  it('fetches the nearest tile alone, and shows every tile light before any is built again', async () => {
    const { stream, all, asked, fetchTile } = setUp({ detailOf: () => 'town' });
    stream.setView(camera());
    expect(fetchTile).toHaveBeenCalledTimes(1);
    await all();
    const count = tilesInView(camera()).length;
    const order = levels(asked).map(([, detail]) => detail);
    expect(order).toEqual([
      ...Array.from({ length: count }, () => 'light'),
      ...Array.from({ length: count }, () => 'town'),
    ]);
  });

  it('keeps every tile light until it is told not to', async () => {
    let hold = true;
    const { stream, all, asked } = setUp({ detailOf: far, hold: () => hold });
    stream.setView(camera());
    await all();
    expect(new Set(levels(asked).map(([, detail]) => detail))).toEqual(new Set(['light']));
    expect(asked.length).toBe(tilesInView(camera()).length);
    hold = false;
    stream.setView(camera());
    await all();
    for (const [key, detail] of new Map(levels(asked)))
      expect(detail, key).toBe(far(distanceTo(tileOf(key), camera())));
  });

  it('builds for new rules at the level that is shown, then at its own', async () => {
    let hold = true;
    const { stream, all, asked, changes } = setUp({ detailOf: () => 'town', hold: () => hold });
    stream.setView(camera());
    await all();
    const count = tilesInView(camera()).length;
    [asked.length, changes.length, hold] = [0, 0, false];
    stream.setRules(rules('s'));
    await all();
    expect(levels(asked).map(([, detail]) => detail)).toEqual([
      ...Array.from({ length: count }, () => 'light'),
      ...Array.from({ length: count }, () => 'town'),
    ]);
  });

  it('keeps a level until a tile is well past the limit', async () => {
    let limit = 300;
    const detailOf = (distanceM: number): Detail => (distanceM > limit ? 'light' : 'town');
    const { stream, all, asked } = setUp({ detailOf });
    stream.setView(camera());
    await all();
    const count = levels(asked).length;
    // Moving the limit stands for moving the camera by as much.
    for (limit of [150, 450, 300]) {
      stream.setView(camera());
      await all();
      expect(levels(asked), `${limit}`).toHaveLength(count);
    }
    limit = 5000;
    stream.setView(camera());
    await all();
    expect(levels(asked).length).toBeGreaterThan(count);
  });

  it('does not build for ever with a build that does not heed the level', async () => {
    const { stream, all, asked } = setUp({ detailOf: far, heedsDetail: false });
    stream.setView(camera());
    await all();
    const count = levels(asked).length;
    for (let i = 0; i < 3; i++) {
      stream.setView(camera());
      await all();
    }
    expect(levels(asked)).toHaveLength(count);
  });

  it('shows every first answer, then the full ones, without a change of the rules', async () => {
    const { stream, all, asked, changes, list } = setUp({ late: 1, workers: 9 });
    stream.setView(camera());
    await all();
    const count = tilesInView(camera()).length;
    const partial = asked.flatMap((request) =>
      request.type === 'build' ? [request.features.partial ?? false] : [],
    );
    expect(partial).toEqual([
      ...Array.from({ length: count }, () => true),
      ...Array.from({ length: count }, () => false),
    ]);
    expect(list('added')).toHaveLength(count);
    expect(list('rebuilt')).toHaveLength(count);
    expect(changes.reduce((sum, { buildingsChanged }) => sum + buildingsChanged, 0)).toBe(0);
  });

  it('does not build a full answer that has nothing more', async () => {
    const { stream, all, builds, fetchTile } = setUp({ late: 0 });
    stream.setView(camera());
    await all();
    const count = tilesInView(camera()).length;
    expect(fetchTile).toHaveBeenCalledTimes(count);
    expect(builds()).toHaveLength(count);
  });

  it('does without a first answer that fails, and keeps one whose full answer fails', async () => {
    const { stream, all, fetchTile, fetchTileFirst, list, dropped, changes } = setUp({
      late: 1,
      workers: 9,
    });
    fetchTileFirst.mockRejectedValueOnce(new Error('503'));
    fetchTile.mockResolvedValueOnce(featuresAt(tilesInView(camera())[0]!, 3));
    fetchTile.mockRejectedValueOnce(new Error('503'));
    stream.setView(camera());
    await all();
    const count = tilesInView(camera()).length;
    expect(list('added')).toHaveLength(count);
    expect(list('rebuilt')).toHaveLength(count - 2);
    expect(dropped()).toHaveLength(0);
    expect(changes.flatMap(({ failed }) => failed)).toHaveLength(1);
    // A full answer that has nothing more ends the trying too.
    const now = vi.spyOn(performance, 'now').mockReturnValue(1e6);
    const [second] = tilesInView(camera()).slice(1);
    fetchTile.mockResolvedValueOnce(featuresAt(second!, 2));
    expect(stream.failing.nextMs).toBe(0);
    stream.setView(camera());
    await all();
    expect(stream.failing).toEqual({ givenUp: 0, nextMs: undefined });
    now.mockRestore();
  });

  it('keeps a tile as it is when its build for new rules fails', async () => {
    const { stream, all, waiting, changes } = setUp();
    stream.setView(camera());
    await all();
    stream.setRules(rules('other'));
    const { request, reply } = waiting.shift()!;
    if (request.type === 'build') reply({ type: 'failed', job: request.job, error: 'no' });
    await all();
    expect(changes.flatMap(({ failed }) => failed)).toHaveLength(1);
    expect(stream.failing).toEqual({ givenUp: 0, nextMs: undefined });
    expect(changes.at(-1)!.pending).toBe(0);
  });

  it('builds only what will still be in view, and that ahead of time', async () => {
    const { stream, all, builds, fetchTile } = setUp();
    const [now, soon] = [camera({ zoom: 13.2 }), camera({ zoom: 15 })];
    const near = tilesInView(soon).map(tileKey);
    expect(tilesInView(camera({ zoom: 13.6 })).length).toBeGreaterThan(near.length);
    stream.setView(now, soon);
    await all();
    expect(builds()).toEqual(near);
    // Out again: nothing of the way is asked for.
    stream.setView(camera({ zoom: 14 }), camera({ zoom: 12.5 }));
    await all();
    expect(fetchTile).toHaveBeenCalledTimes(near.length);
  });

  it('finishes what it builds for a camera that stops short of the town, once', async () => {
    const { stream, all, builds, asked } = setUp({ stays: true });
    stream.setView(camera({ zoom: 13 }), camera());
    await turn();
    const [first] = builds();
    stream.setView(camera({ zoom: 13.2 }));
    expect(asked.filter(({ type }) => type === 'cancel')).toHaveLength(0);
    await all();
    expect(builds()).toEqual([first]);
    stream.setView(camera());
    await all();
    expect(builds().filter((key) => key === first)).toHaveLength(1);
  });

  it('starts on a fast way in with the two tiles where it goes, and with the rest when it slows', async () => {
    const { stream, all, builds } = setUp();
    const near = tilesInView(camera()).map(tileKey);
    expect(near.length).toBeGreaterThan(2);
    stream.setView(camera({ zoom: 13.2 }), camera());
    await all();
    expect(builds()).toEqual(near.slice(0, 2));
    stream.setView(camera());
    await all();
    expect(builds()).toEqual(near);
  });

  it('builds no tile a second time for a camera that is on its way', async () => {
    const { stream, all, asked } = setUp({ detailOf: () => 'town' });
    stream.setView(camera({ zoom: 14.4 }), camera({ zoom: 15.4 }));
    await all();
    expect(new Set(levels(asked).map(([, detail]) => detail))).toEqual(new Set(['light']));
    stream.setView(camera({ zoom: 15.4 }));
    await all();
    expect(levels(asked).at(-1)![1]).toBe('town');
  });

  it('shows what was being built when its tile is in view for the last moment', async () => {
    const { stream, answer, asked, list } = setUp();
    stream.setView(camera());
    await turn();
    const [first] = tilesInView(camera());
    const away = camera({ lon: 9 });
    stream.setView(camera(), away);
    expect(asked.filter(({ type }) => type === 'cancel')).toHaveLength(0);
    await answer();
    expect(list('added')).toEqual([tileKey(first!)]);
  });

  it('gives the next tile to a worker that has nothing to do, not to one that is late', async () => {
    const { stream, waiting } = setUp({ workers: 2 });
    stream.setView(camera());
    await turn();
    const [late] = waiting;
    stream.setView(camera({ lon: 9 }));
    await turn();
    await turn();
    const next = waiting.find(({ request }) => request !== late!.request)!;
    expect(next.by).not.toBe(late!.by);
  });

  it('keeps the town of a camera that goes out, for when it comes back, but not for ever', async () => {
    const { stream, all, builds, dropped } = setUp({ stays: true });
    stream.setView(camera());
    await all();
    const count = builds().length;
    for (const zoom of [13.4, 12, 11.2, 13, 14.4]) {
      stream.setView(camera({ zoom }));
      await all();
    }
    expect(builds()).toHaveLength(count);
    expect(dropped()).toEqual([]);
    stream.setView(camera({ zoom: 10.5 }));
    await turn();
    expect(dropped()).toHaveLength(count);
  });

  it('keeps no more out of view than its part of the limit', async () => {
    const { stream, all } = setUp({ stays: true, maxBytes: 700 });
    stream.setView(camera());
    await all();
    expect(stream.bytes).toBe(600);
    stream.setView(camera({ zoom: 13 }));
    expect(stream.bytes).toBe(400);
  });

  it('says nothing after it was ended', async () => {
    const { stream, all, changes, ended } = setUp({ workers: 2 });
    stream.setView(camera());
    await turn();
    stream.dispose();
    changes.length = 0;
    await all();
    stream.setView(camera());
    await turn();
    expect(changes).toEqual([]);
    expect(ended()).toBe(2);
  });
});
