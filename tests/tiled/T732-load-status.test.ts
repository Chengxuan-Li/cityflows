import { describe, expect, it } from 'vitest';
import {
  GONE_MS,
  STALL_MS,
  loadStatus,
  loadWords,
  type LoadStatus,
} from '../../src/tiled/load-status';
import type { TiledStats } from '../../src/tiled/view';

// TASK-732: the tiled page's loading status (load-status.ts), docked in the map's corner: the
// stage from the page's own stats (the 3D view's tiles by their class in the queue, the 2D map's
// tiles, the traffic's core and clock), a fraction that never goes back, "Done" once the view is
// complete and the cars run, then gone; a stall or an error stays.

type Classes = [number, number, number, number, number, number];
interface Load {
  mode?: '2d' | '3d';
  tiles?: Classes;
  pending?: Classes;
  arrived?: Classes;
  packs?: number;
  traffic?: boolean | null;
  core?: boolean;
  timeS?: number | null;
  map?: [number, number];
  error?: string | null;
  joined?: number;
}

const zero: Classes = [0, 0, 0, 0, 0, 0];
const sum = (c: Classes) => c.reduce((a, b) => a + b, 0);

/** The stats the status reads; the rest of TiledStats does not matter to it. */
function stats(l: Load): TiledStats {
  const tiles = l.tiles ?? zero;
  const pending = l.pending ?? tiles;
  return {
    mode: l.mode ?? '3d',
    traffic: l.traffic === undefined ? true : l.traffic,
    core: l.core ? { bytes: 1, fetchMs: 1, decodeMs: 1 } : null,
    timeS: l.timeS ?? null,
    error: l.error ?? null,
    map: {
      loaded: l.map?.[0] ?? 0,
      wantedIn: l.map?.[0] ?? 0,
      wanted: l.map?.[1] ?? 0,
      bytes: 0,
      requested: 0,
      inFlight: 0,
      total: 0,
    },
    cells: { loaded: 0, bytes: 0, requested: 0, inFlight: 0 },
    day: null,
    view3d:
      l.mode === '2d'
        ? null
        : {
            joins: { tiles: l.joined ?? 0 },
            decode: { tiles: l.joined ?? 0 },
            view: {
              tiles: sum(tiles),
              pending: sum(pending),
              packs: l.packs ?? 0,
              waiting: [],
              classes: { tiles, pending, arrived: l.arrived ?? zero },
            },
          },
  } as unknown as TiledStats;
}

/** The statuses of a load's steps, one a second. */
function run(steps: Load[], startMs = 0) {
  let was: LoadStatus | null = null;
  return steps.map((step, k) => (was = loadStatus(stats(step), was, startMs + k * 1000)));
}

describe('T732: the loading status', () => {
  it('goes through the 3D stages to Done, its fraction never going back, then goes', () => {
    const tiles: Classes = [0, 70, 30, 15, 85, 0];
    const steps: Load[] = [
      { traffic: null },
      { tiles: [0, 7, 18, 11, 0, 0], packs: 2 },
      { tiles, arrived: [0, 20, 0, 0, 0, 0], joined: 20 },
      { tiles, pending: [0, 10, 2, 15, 85, 0], joined: 90 },
      { tiles, pending: [0, 0, 0, 15, 85, 0], joined: 100 },
      // The camera moved: more tiles wanted, the shown share less.
      { tiles: [0, 140, 60, 30, 170, 0], pending: [0, 0, 30, 30, 170, 0], joined: 110 },
      { tiles, pending: [0, 0, 0, 0, 40, 0], joined: 150 },
      { tiles, pending: zero, joined: 190 },
      { tiles, pending: zero, joined: 190, map: [20, 64] },
      { tiles, pending: zero, joined: 190, map: [30, 64], core: true },
      { tiles, pending: zero, joined: 190, map: [40, 64], core: true, timeS: 28_200 },
      { tiles, pending: zero, joined: 190, map: [40, 64], core: true, timeS: 28_201 },
      { tiles, pending: zero, joined: 190, map: [60, 64], core: true, timeS: 28_202 },
    ];
    const seen = run(steps);
    expect(seen.map((s) => s.stage)).toEqual([
      'buildings',
      'buildings',
      'buildings',
      'buildings',
      'ground',
      'streets',
      'ground',
      'traffic',
      'traffic',
      'traffic',
      'done',
      'done',
      'done',
    ]);
    for (let k = 1; k < seen.length; k++)
      expect(seen[k]!.fraction).toBeGreaterThanOrEqual(seen[k - 1]!.fraction);
    // The view is most of the bar; the traffic the rest; full only when done.
    expect(seen[6]!.fraction).toBeLessThan(0.8);
    expect(seen[9]!.fraction).toBeGreaterThan(0.8);
    expect(seen[9]!.fraction).toBeLessThan(1);
    expect(seen[10]!.fraction).toBe(1);
    expect(seen.map(loadWords).slice(3, 11)).toEqual([
      'Loading buildings',
      'Loading ground and water',
      'Loading streets',
      'Loading ground and water',
      'Loading traffic',
      'Loading traffic',
      'Loading traffic',
      'Done',
    ]);
    // "Done" shows a moment, then the status goes.
    expect(GONE_MS).toBe(2000);
    expect(seen[11]!.gone).toBe(false);
    expect(seen[12]!.gone).toBe(true);
    expect(seen.slice(0, 11).some((s) => s.gone)).toBe(false);
  });

  it('waits for the cars as well as the view, and for the view as well as the cars', () => {
    const tiles: Classes = [0, 10, 5, 0, 5, 0];
    // The cars came first (the view's wait gave up after 30 s): not done till the view is.
    const cars = run([
      { tiles, pending: [0, 0, 0, 0, 3, 0], core: true, timeS: 1 },
      { tiles, pending: zero, core: true, timeS: 2 },
    ]);
    expect(cars.map((s) => s.stage)).toEqual(['ground', 'done']);
    // A release without traffic: done with its view.
    const alone = run([
      { tiles, traffic: false, pending: [0, 4, 0, 0, 0, 0] },
      { tiles, traffic: false, pending: zero },
    ]);
    expect(alone.map((s) => s.stage)).toEqual(['buildings', 'done']);
  });

  it('follows the 2D map: its streets, then the traffic', () => {
    const seen = run([
      { mode: '2d', traffic: null },
      { mode: '2d', map: [10, 40] },
      { mode: '2d', map: [40, 40], core: true },
      { mode: '2d', map: [40, 40], core: true, timeS: 7 },
    ]);
    expect(seen.map((s) => s.stage)).toEqual(['streets', 'streets', 'traffic', 'done']);
    expect(seen[1]!.fraction).toBeGreaterThan(0);
    expect(seen[2]!.fraction).toBeGreaterThan(seen[1]!.fraction);
  });

  it('says so when nothing moves, and when the load failed, and stays', () => {
    const tiles: Classes = [0, 10, 0, 0, 0, 0];
    const still: Load = { tiles, pending: [0, 6, 0, 0, 0, 0], joined: 4 };
    let was = loadStatus(stats(still), null, 0);
    was = loadStatus(stats(still), was, STALL_MS - 1);
    expect(was.stalled).toBe(false);
    was = loadStatus(stats(still), was, STALL_MS);
    expect(was.stalled).toBe(true);
    expect(loadWords(was)).toBe('Loading stalled: nothing new for 20 s');
    expect(was.gone).toBe(false);
    // A tile in: no longer stalled.
    was = loadStatus(
      stats({ ...still, pending: [0, 5, 0, 0, 0, 0], joined: 5 }),
      was,
      STALL_MS + 1,
    );
    expect(was.stalled).toBe(false);
    const failed = loadStatus(stats({ ...still, error: 'packs/x: 503' }), was, STALL_MS + 2);
    expect(failed.failed).toBe(true);
    expect(loadWords(failed)).toBe('Loading failed');
    expect(loadStatus(stats({ ...still, error: 'x' }), failed, 600_000).gone).toBe(false);
  });
});
