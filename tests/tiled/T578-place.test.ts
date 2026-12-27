import { describe, expect, test } from 'vitest';
import { categoryRuns } from '../../src/tiled/layers/trains/files';
import {
  joinNetwork,
  pointOn,
  spanLength,
  type Network,
  type Span,
} from '../../src/tiled/layers/trains/network';
import {
  bodyOf,
  placePattern,
  resolveClashes,
  runTimes,
  stopMatcher,
} from '../../src/tiled/layers/trains/place';
import { origin, stops, TILE, trip, units } from './t578-fixture';

// TASK-578: the units' rail joined, the stops matched and the trips routed on it.
const net = joinNetwork(units, origin, TILE);
const candidates = stopMatcher(net, units);
const place = (ids: (keyof typeof stops)[]) =>
  placePattern(
    net,
    'rail',
    'S',
    ids.map((id) => ({ ...stops[id], candidates: candidates(stops[id], 'rail') })),
  );
/** The point `m` along a run. */
const along = (n: Network, spans: Span[], m: number) => {
  let left = m;
  for (const s of spans) {
    const len = spanLength(s);
    if (left <= len) {
      const dir = s.to >= s.from ? 1 : -1;
      return pointOn(n.pieces[s.state >> 1]!, s.from + dir * left);
    }
    left -= len;
  }
  throw new Error('beyond the run');
};

describe('T578 network and placement', () => {
  test('the units join at the seam and the pieces are cut at the geometry grid', () => {
    expect(net.open.size).toBe(0);
    // Each piece lies in one tile; the 1.5 km westerly pieces are cut at x = -1000.
    for (const p of net.pieces) {
      const [c, r] = p.tile.split('_').map(Number) as [number, number];
      for (const x of p.xs) {
        expect(x).toBeGreaterThanOrEqual(origin.x + c * TILE - 1e-6);
        expect(x).toBeLessThanOrEqual(origin.x + (c + 1) * TILE + 1e-6);
      }
      expect(r).toBe(5);
    }
    expect(net.pieces.length).toBe(10);
    const total = net.pieces.reduce((s, p) => s + p.lengthM, 0);
    expect(total).toBeCloseTo(6000, 6);
  });

  test('a stop matches its named platform tracks first, then the tracks near it', () => {
    const c = candidates(stops.w, 'rail');
    expect(c.length).toBeGreaterThanOrEqual(2);
    expect(c[0]!.source).toBe('0|pw');
    expect(c[1]!.source).toBe('0|pw');
    expect(c.slice(0, 2).every((x) => x.cost < 50)).toBe(true);
    // A tram finds no rail.
    expect(candidates(stops.w, 'tram')).toEqual([]);
  });

  test('a trip keeps to its own track of the pair, across the seam and the tunnel', () => {
    const east = place(['w', 'e']);
    expect(east.failures).toEqual([]);
    expect(east.parts).toHaveLength(1);
    const { runs, calls } = east.parts[0]!.placed;
    expect(runs).toHaveLength(1);
    const run = runs[0]!;
    // Every stretch on y = 0 (eastbound), running forwards, continuous.
    for (const s of run) {
      const p = net.pieces[s.state >> 1]!;
      expect(p.ys[0]).toBe(0);
      expect(s.state & 1).toBe(1);
    }
    // The heads stand half a train beyond the platforms' middles.
    const half = (categoryRuns.S.cars * categoryRuns.S.pitchM) / 2;
    expect(along(net, run, calls[0]!.at).x).toBeCloseTo(-1300 + half, 0);
    expect(along(net, run, calls[1]!.at).x).toBeCloseTo(1300 + half, 0);
    // The run starts at least a train behind the first head.
    expect(calls[0]!.at).toBeGreaterThanOrEqual(2 * half - 1e-6);
    const west = place(['e', 'w']).parts[0]!.placed;
    for (const s of west.runs[0]!) expect(net.pieces[s.state >> 1]!.ys[0]).toBe(4);
  });

  test('a trip turns back at a terminus: a second run from where the train stood', () => {
    const there = place(['w', 'e', 'w']);
    expect(there.parts).toHaveLength(1);
    const { runs, calls } = there.parts[0]!.placed;
    expect(runs).toHaveLength(2);
    expect(calls[1]!.run).toBe(0);
    expect(calls[1]!.leaveRun).toBe(1);
    // The train's tail before the turn is its head after it.
    const half = (categoryRuns.S.cars * categoryRuns.S.pitchM) / 2;
    const tail = along(net, runs[0]!, calls[1]!.at - 2 * half);
    const head = along(net, runs[1]!, calls[1]!.leaveAt);
    expect(Math.hypot(tail.x - head.x, tail.y - head.y)).toBeLessThan(1);
    expect(along(net, runs[1]!, calls[2]!.at).x).toBeCloseTo(-1300 - half, 0);
  });

  test('a stop off the network splits the trip, and a part of one stop is dropped', () => {
    const far = { id: 'x', name: 'Elsewhere', x: 50000, y: 0 };
    const placed = placePattern(net, 'rail', 'S', [
      { ...stops.w, candidates: candidates(stops.w, 'rail') },
      { ...stops.e, candidates: candidates(stops.e, 'rail') },
      { ...far, candidates: candidates(far, 'rail') },
    ]);
    expect(placed.parts).toHaveLength(1);
    expect(placed.failures).toEqual([{ reason: 'no candidates', stop: 2 }]);
  });

  test('times as the train runs: each call dwells, the ends stand a minute', () => {
    const times = runTimes(
      'S',
      [
        { arrivalS: 1000, departureS: 1000 },
        { arrivalS: 1300, departureS: 1300 },
        { arrivalS: 1600, departureS: 1600 },
      ],
      [2000, 2000],
    );
    expect(times[0]).toBe(940);
    expect(times[1]).toBe(1000);
    expect(times[3]! - times[2]!).toBeCloseTo(categoryRuns.S.dwellS, 6);
    expect(times[5]).toBe(1660);
    // No dwell taken from a leg that has no time to spare at the category's acceleration.
    const tight = runTimes(
      'S',
      [
        { arrivalS: 0, departureS: 0 },
        { arrivalS: 60, departureS: 60 },
        { arrivalS: 120, departureS: 120 },
      ],
      [1000, 1000],
    );
    // TASK-592: a leg the minutes leave too short for the S-Bahn's top speed arrives a little late.
    expect(tight[2]! - tight[1]!).toBeGreaterThanOrEqual(60);
    expect(tight[2]!).toBeLessThanOrEqual(60 + 30);
    expect(tight[1]).toBe(0);
  });

  test('two trains due at one platform at once stand on the two tracks', () => {
    const stopsOf = (ids: (keyof typeof stops)[]) =>
      ids.map((id, call) => ({ ...stops[id], candidates: candidates(stops[id], 'rail'), call }));
    // Two trips due at Ostend at the same time, both from Westend: the second must wait elsewhere.
    const group = {
      trips: [trip('t1', 3600), trip('t2', 3600)],
      stops: stopsOf(['w', 'e']),
      placed: place(['w', 'e']),
    };
    const { groups, moved } = resolveClashes(net, [group]);
    expect(moved).toBe(1);
    const bodies = groups.map((g) => bodyOf(g.placed.parts[0]!.placed, 1, 135));
    const ys = bodies.map((b) => net.pieces[b[0]!.piece]!.ys[0]);
    expect(new Set(ys).size).toBe(2);
  });
});
