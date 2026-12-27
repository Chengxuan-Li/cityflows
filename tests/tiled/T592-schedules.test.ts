import { describe, expect, test } from 'vitest';
import {
  bareplatformName,
  nameLikeness,
  otherStationPart,
  type GtfsTrip,
} from '../../src/importers/gtfs/gtfs';
import { boardBesideBody } from '../../src/tiled/layers/trains/build';
import { categoryRuns, trainLengthM } from '../../src/tiled/layers/trains/files';
import { joinNetwork, pointOn, spanLength, type Span } from '../../src/tiled/layers/trains/network';
import {
  BUFFER_GAP_M,
  coupledLegs,
  LATE_S,
  leastTime,
  placePattern,
  runTimes,
  stopMatcher,
  terminusStands,
  TERMINUS_STAND_S,
  uncouple,
} from '../../src/tiled/layers/trains/place';
import { eastUnit, origin, stops, TILE, westUnit } from './t578-fixture';

// TASK-592: the long-distance and regional trains as the timetable runs them.

/** The test line with Ostend's platform reaching to 20 m short of its buffer stop (x = 1500). */
const terminus = {
  ...eastUnit,
  platforms: eastUnit.platforms.map((p) => ({
    ...p,
    points: [
      [1230, 1],
      [1480, 1],
      [1480, 3],
      [1230, 3],
    ] as [number, number][],
  })),
};
const net = joinNetwork([westUnit, terminus], origin, TILE);
const candidates = stopMatcher(net, [westUnit, terminus]);
const along = (spans: Span[], m: number) => {
  let left = m;
  for (const s of spans) {
    const len = spanLength(s);
    if (left <= len) {
      const dir = s.to >= s.from ? 1 : -1;
      return pointOn(net.pieces[s.state >> 1]!, s.from + dir * left);
    }
    left -= len;
  }
  throw new Error('beyond the run');
};

describe('T592 trains at a terminus', () => {
  test('a train turning back at a buffer stop pulls up to it, and leaves from there', () => {
    const placed = placePattern(
      net,
      'rail',
      'RB',
      (['w', 'e', 'w'] as const).map((id) => ({
        ...stops[id],
        candidates: candidates(stops[id], 'rail', { perTrack: true }),
      })),
    );
    const { runs, calls } = placed.parts[0]!.placed;
    expect(runs).toHaveLength(2);
    const length = trainLengthM('RB');
    // Its head the gap short of the buffer at x = 1500.
    expect(along(runs[0]!, calls[1]!.at).x).toBeCloseTo(1500 - BUFFER_GAP_M, 0);
    // Turned back, its head is where its tail stood.
    expect(along(runs[1]!, calls[1]!.leaveAt).x).toBeCloseTo(1500 - BUFFER_GAP_M - length, 0);
    // Westend's buffer lies 130 m beyond its platform: there the train's middle stands at the
    // platform's middle as before.
    expect(along(runs[1]!, calls[2]!.at).x).toBeCloseTo(-1300 - length / 2, 0);
  });

  test('a train starting at a buffer stop stands with its tail the gap from it', () => {
    const placed = placePattern(
      net,
      'rail',
      'RB',
      (['e', 'w'] as const).map((id) => ({
        ...stops[id],
        candidates: candidates(stops[id], 'rail', { perTrack: true }),
      })),
    );
    const { runs, calls } = placed.parts[0]!.placed;
    const head = along(runs[0]!, calls[0]!.at);
    expect(head.x).toBeCloseTo(1500 - BUFFER_GAP_M - trainLengthM('RB'), 0);
  });

  test('one candidate a side of a platform for a train', () => {
    const c = candidates(stops.w, 'rail', { perTrack: true });
    const named = c.filter((x) => x.source === '0|pw');
    expect(named).toHaveLength(2);
    expect(new Set(named.map((x) => net.pieces[x.piece]!.ys[0]))).toEqual(new Set([0, 4]));
  });
});

describe('T592 longer stands at a terminus', () => {
  const group = (id: string, ids: ('w' | 'e')[], startS: number) => {
    const trip: GtfsTrip = {
      id,
      category: 'RB',
      line: 'RB1',
      mode: 'rail',
      calls: ids.map((stop, k) => ({
        stop,
        arrivalS: startS + 300 * k,
        departureS: startS + 300 * k,
      })),
    };
    const ps = ids.map((sid, call) => ({
      ...stops[sid],
      candidates: candidates(stops[sid], 'rail', { perTrack: true }),
      call,
    }));
    return { trips: [trip], stops: ps, placed: placePattern(net, 'rail', 'RB', ps) };
  };

  test('a train stands longer at the buffer while its track is free, not at a through end', () => {
    const a = group('a', ['w', 'e'], 1000);
    const b = group('b', ['w', 'e'], 1500);
    const out = terminusStands([a, b]);
    // Westend's buffer is beyond its platform: no longer stand there.
    expect(out.get(a.trips[0]!)?.before ?? 0).toBe(0);
    // a reaches Ostend at 1300 and stands from 1300 to 1360; b stands there from 1800: a keeps the
    // track until a minute before b appears.
    expect(out.get(a.trips[0]!)!.after).toBeCloseTo(1800 - 60 - 1360, 6);
    expect(out.get(b.trips[0]!)!.after).toBeCloseTo(TERMINUS_STAND_S - 60, 6);
  });
});

describe('T592 times as the train runs them', () => {
  test('the least time of a leg: to the top speed and back', () => {
    // 3 km at 0.7 m/s² and 160 km/h: 3000/44.4 + 44.4/0.7.
    const v = 160 / 3.6;
    expect(leastTime(3000, 0.7, v)).toBeCloseTo(3000 / v + v / 0.7, 6);
    // A short leg never reaches the top speed.
    expect(leastTime(500, 0.7, v)).toBeCloseTo(2 * Math.sqrt(500 / 0.7), 6);
    expect(leastTime(0, 0.7, v)).toBe(0);
  });

  test('a leg the minutes leave too short arrives a little late, never leaves early', () => {
    const calls = [
      { arrivalS: 0, departureS: 0 },
      { arrivalS: 120, departureS: 180 },
      { arrivalS: 300, departureS: 360 },
    ];
    // 4.1 km in two minutes: more than an RB can at 160 km/h.
    const t = runTimes('RB', calls, [4126, 1000]);
    expect(t[1]).toBe(0);
    expect(t[2]! - 120).toBeGreaterThan(0);
    expect(t[2]! - 120).toBeLessThanOrEqual(LATE_S);
    expect(t[3]).toBeGreaterThanOrEqual(180);
    for (let k = 0; k < t.length - 1; k++) expect(t[k + 1]!).toBeGreaterThanOrEqual(t[k]!);
  });

  test('a leg of no time at all gets time: no train jumps from stop to stop', () => {
    const calls = [
      { arrivalS: 0, departureS: 0 },
      { arrivalS: 60, departureS: 60 },
      { arrivalS: 60, departureS: 60 },
      { arrivalS: 120, departureS: 120 },
    ];
    const t = runTimes('Tram', calls, [500, 400, 500]);
    for (let k = 0; k < 3; k++) expect(t[2 * k + 2]! - t[2 * k + 1]!).toBeGreaterThan(20);
    for (let k = 0; k < 4; k++) {
      expect(t[2 * k]! - calls[k]!.arrivalS).toBeLessThanOrEqual(LATE_S);
      if (k > 0 && k < 3) expect(t[2 * k + 1]!).toBeGreaterThanOrEqual(calls[k]!.departureS);
    }
  });

  test('a dwell is taken no more than LATE_S either way of the minute', () => {
    const t = runTimes(
      'ICE',
      [
        { arrivalS: 0, departureS: 0 },
        { arrivalS: 1200, departureS: 1200 },
        { arrivalS: 2400, departureS: 2400 },
      ],
      [20000, 20000],
    );
    expect(t[3]! - t[2]!).toBeCloseTo(2 * LATE_S, 6);
    expect(categoryRuns.ICE.dwellS).toBeGreaterThan(2 * LATE_S);
  });
});

describe('T592 coupled portions', () => {
  const call = (stop: string, s: number) => ({ stop, arrivalS: s, departureS: s + 60 });
  const rail = (
    id: string,
    category: GtfsTrip['category'],
    calls: GtfsTrip['calls'],
  ): GtfsTrip => ({
    id,
    category,
    line: category,
    mode: category === 'Tram' ? 'tram' : 'rail',
    calls,
  });
  const name = (id: string) => id.toUpperCase();

  test('the shorter portion is cut where it runs with the other, keeping its destination', () => {
    const a = rail('a', 'RB', [call('k', 0), call('b', 600), call('m', 1200), call('f', 1800)]);
    const b = rail('b', 'RB', [
      call('x', 0),
      call('k', 300),
      call('b', 600),
      call('m', 1200),
      call('f', 1800),
    ]);
    // b (the longer) is kept; a leaves k at another time, so only b - m - f run coupled.
    const out = uncouple([a, b], name);
    expect(out.cut).toBe(1);
    expect(out.legs).toBe(2);
    const parts = out.trips.filter((t) => t.id.startsWith('a'));
    expect(parts).toHaveLength(1);
    expect(parts[0]!.calls.map((c) => c.stop)).toEqual(['k', 'b']);
    expect(parts[0]!.dest).toBe('f');
    expect(out.trips.find((t) => t.id === 'b')).toBe(b);
  });

  test('one shared leg is two trains due at once; trams are never coupled', () => {
    const a = rail('a', 'S', [call('p', 0), call('q', 300), call('r', 600)]);
    const b = rail('b', 'S', [call('o', 0), call('p', 0), call('q', 300), call('z', 700)]);
    expect(coupledLegs([a, b], (t, k) => t.calls[k]!.stop)[1]!.some(Boolean)).toBe(false);
    const c = rail('c', 'Tram', [call('p', 0), call('q', 300), call('r', 600)]);
    const d = rail('d', 'Tram', [call('p', 0), call('q', 300), call('r', 600)]);
    expect(
      coupledLegs([c, d], (t, k) => t.calls[k]!.stop)
        .flat()
        .some(Boolean),
    ).toBe(false);
  });
});

describe('T592 station names', () => {
  test("a station's parts are told apart", () => {
    expect(otherStationPart('Frankfurt(Main)Hbf', 'Frankfurt Hbf (tief)')).toBe(true);
    expect(otherStationPart('Frankfurt Hbf (tief)', 'Frankfurt (Main) Hauptbahnhof')).toBe(false);
    expect(
      otherStationPart(
        'Frankfurt(M) Flughafen Fernbf',
        'Frankfurt am Main Flughafen Regionalbahnhof',
      ),
    ).toBe(true);
    expect(
      otherStationPart('Frankfurt(M) Flughafen Fernbf', 'Frankfurt am Main Flughafen Fernbahnhof'),
    ).toBe(false);
    expect(
      nameLikeness('Frankfurt(M) Flughafen Fernbf', 'Frankfurt am Main Flughafen Fernbahnhof'),
    ).toBe(1);
  });

  test('a platform named by its number alone', () => {
    expect(bareplatformName('Bstg. 12/13')).toBe(true);
    expect(bareplatformName('Bstg. 022/23')).toBe(true);
    expect(bareplatformName('Bstg. 1+1a')).toBe(true);
    expect(bareplatformName('Frankfurt (Main) Hauptbahnhof')).toBe(false);
  });
});

describe('T592 boards beside a standing train', () => {
  test("the nearest platform's board within reach, none beyond", () => {
    const board = (name: string, y: number) => ({
      name,
      x: 0,
      y,
      outline: [
        [-100, y - 3],
        [100, y - 3],
        [100, y + 3],
        [-100, y + 3],
      ] as [number, number][],
    });
    const boards = [board('a', 5), board('b', 20)];
    const body = [-50, 0, 50].map((x) => ({ x, y: 0 }));
    expect(boardBesideBody(boards, body)?.name).toBe('a');
    expect(
      boardBesideBody(
        boards,
        body.map((q) => ({ ...q, y: 13.5 })),
      )?.name,
    ).toBe('b');
    expect(
      boardBesideBody(
        boards,
        body.map((q) => ({ ...q, y: -10 })),
      ),
    ).toBe(null);
  });
});
