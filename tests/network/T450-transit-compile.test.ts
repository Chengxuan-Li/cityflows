import { describe, expect, test } from 'vitest';
import { transitTown } from '../../src/fixtures/transit-plan';
import { compile } from '../../src/network';
import type { City, Line, OperationsPlan, TransitStopSpec } from '../../src/schema';

type Town = ReturnType<typeof transitTown>;

function compiled(city: City) {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return {
    transit: result.compiled.transit!,
    compiled: result.compiled,
    warnings: result.diagnostics.filter(({ code }) => code.startsWith('transit_')),
  };
}

const bus = (plan: OperationsPlan, name: string) =>
  Object.values(plan.lines).find((line) => line.name === name)!;
const stopOf = (plan: OperationsPlan, line: Line, i = 0) =>
  plan.stops[line.patterns[0]!.stops[i]!.stop]!;
const onRoad = (stop: TransitStopSpec) => {
  if (stop.at.kind !== 'road') throw new Error('not on a road');
  return stop.at;
};

test('the fixture plan compiles without a warning, its ways in order along the stops', () => {
  const { city, lines } = transitTown();
  const { transit, compiled: c, warnings } = compiled(city);
  expect(warnings).toEqual([]);
  expect(transit.linesOff).toBe(0);
  expect(transit.lines.map(({ id }) => id)).toEqual(Object.values(lines).sort());
  for (const line of transit.lines)
    for (const idx of line.patterns) {
      const pattern = transit.patterns[idx]!;
      expect(pattern.turn).toBeDefined();
      if (line.mode !== 'bus') {
        expect(pattern.legs).toEqual([]);
        continue;
      }
      expect(pattern.legs).toHaveLength(pattern.stops.length - 1);
      pattern.legs.forEach((leg, i) => {
        const [from, to] = [pattern.stops[i]!, pattern.stops[i + 1]!].map(
          ({ stop }) => c.lanes[transit.stops[stop]!.lane]!.road,
        );
        expect([leg.roads[0], leg.roads.at(-1)]).toEqual([from, to]);
        expect(leg.lengthM).toBeGreaterThan(50);
        // Free flow at 50 km/h, the speed of every street and of the buses.
        expect(leg.driveS).toBeCloseTo(leg.lengthM / (50 / 3.6), 6);
      });
    }
  const layby = transit.stops.find(({ bay }) => bay === 'layby')!;
  expect([layby.capacity, layby.bayCapacity]).toEqual([1, 2]);
  // Plain data: it crosses to the worker.
  expect(structuredClone(transit)).toEqual(transit);
  expect(compiled(city).transit).toEqual(transit);
});

describe('each bad plan gives its warning and turns only its line off', () => {
  const cases: Record<string, [code: string, line: string, spoil: (town: Town) => void]> = {
    'a lane buses may not use': [
      'transit_no_bus_lane',
      '2',
      ({ city }) => {
        const at = onRoad(stopOf(city.transit, bus(city.transit, '2')));
        // The road stays open to buses, as does the other line's way.
        city.roads[at.roadId]!.lanes[0]!.allowed = ['car'];
      },
    ],
    'a stop kept as unused': [
      'transit_no_bus_lane',
      '2',
      ({ city }) => {
        const stop = stopOf(city.transit, bus(city.transit, '2'));
        stop.at = { kind: 'unused', pos: { x: 0, y: 0 }, reason: 'no_road' };
      },
    ],
    'a stop past its lane': [
      'transit_stop_off_lane',
      '2',
      ({ city }) => {
        onRoad(stopOf(city.transit, bus(city.transit, '2'))).positionM = 130;
      },
    ],
    'a path with a gap': [
      'transit_path_broken',
      '1',
      ({ city }) => {
        const path = bus(city.transit, '1').patterns[0]!.path!;
        if (path.kind === 'roads') path.roads.splice(2, 1);
      },
    ],
    'a path that misses a stop': [
      'transit_path_broken',
      '1',
      ({ city }) => {
        const { patterns } = bus(city.transit, '1');
        patterns[0]!.stops[1]!.stop = patterns[1]!.stops[1]!.stop;
      },
    ],
    'a turn at the same stop that goes on elsewhere': [
      'transit_path_broken',
      '1',
      ({ city }) => {
        bus(city.transit, '1').patterns[0]!.turn = { kind: 'sameStop' };
      },
    ],
    'one stop': [
      'transit_few_stops',
      '2',
      ({ city }) => {
        bus(city.transit, '2').patterns[0]!.stops.length = 1;
      },
    ],
    'a negative dwell': [
      'transit_dwell_negative',
      '1',
      ({ city }) => {
        bus(city.transit, '1').patterns[1]!.stops[1]!.minDwellS = -1;
      },
    ],
    'a window past 30:00': [
      'transit_window_outside_day',
      '1',
      ({ city }) => {
        const { service } = bus(city.transit, '1').patterns[0]!;
        if (service.kind === 'headway') service.windows[0]!.toS = 30 * 3600 + 1;
      },
    ],
    'trips out of order': [
      'transit_window_outside_day',
      '2',
      ({ city }) => {
        const { service } = bus(city.transit, '2').patterns[0]!;
        if (service.kind === 'trips') service.departS.reverse();
      },
    ],
    'a depot nothing leaves': [
      'transit_depot_unreachable',
      '1',
      ({ city }) => {
        const place = city.places[Object.keys(city.places)[0]!]!;
        place.connectors = place.connectors.filter(({ direction }) => direction !== 'out');
      },
    ],
    'a road that is gone': [
      'transit_missing_ref',
      '2',
      ({ city }) => {
        onRoad(stopOf(city.transit, bus(city.transit, '2'))).roadId = 'r:9999';
      },
    ],
    'a vehicle type that is gone': [
      'transit_missing_ref',
      'T',
      ({ city }) => {
        bus(city.transit, 'T').vehicleType = 'vt:9999';
      },
    ],
    'a depot that is gone': [
      'transit_missing_ref',
      '1',
      ({ city }) => {
        bus(city.transit, '1').depot = 'dp:9999';
      },
    ],
    'a tram stop that is gone': [
      'transit_missing_ref',
      'T',
      ({ city }) => {
        const at = stopOf(city.transit, bus(city.transit, 'T')).at;
        if (at.kind === 'tramStop') at.id = 'ts:9999';
      },
    ],
    'a gateway that is gone': [
      'transit_missing_ref',
      '2',
      ({ city }) => {
        bus(city.transit, '2').patterns[0]!.turn = {
          kind: 'gateway',
          out: 'p:9999',
          in: 'p:9999',
        };
      },
    ],
  };
  test.for(Object.entries(cases))('%s', ([, [code, name, spoil]]) => {
    const town = transitTown();
    const before = structuredClone(town.city);
    const clean = compiled(before);
    spoil(town);
    const { transit, warnings } = compiled(town.city);
    expect(new Set(warnings.map((w) => w.code))).toEqual(new Set([code]));
    expect(warnings.every(({ severity }) => severity === 'warning')).toBe(true);
    const off = transit.lines.filter((line) => line.off.length);
    expect(off.map((line) => [line.name, line.off])).toEqual([[name, [code]]]);
    expect(transit.linesOff).toBe(1);
    expect(off[0]!.patterns).toEqual([]);
    // The line is named by its warning, and the other lines are as before.
    expect(warnings.some(({ refs }) => refs.includes(off[0]!.id))).toBe(true);
    for (const line of transit.lines.filter(({ off }) => !off.length)) {
      const same = clean.transit.lines[line.idx]!;
      const stripped = (t: typeof transit, patterns: number[]) =>
        patterns.map((idx) => ({ ...t.patterns[idx]!, idx: 0 }));
      expect(stripped(transit, line.patterns)).toEqual(stripped(clean.transit, same.patterns));
    }
  });

  test('a missing stop in a disruption is a warning, and the disruption is left out', () => {
    const { city, lines } = transitTown();
    city.transit.disruptions = [
      { kind: 'closeStop', stop: 'sp:9999', fromS: 0, toS: 3600 },
      { kind: 'cancelTrips', line: lines.ring, fromS: 0, toS: 3600 },
    ];
    const { transit, warnings } = compiled(city);
    expect(warnings.map(({ code, refs }) => [code, refs])).toEqual([
      ['transit_missing_ref', ['sp:9999']],
    ]);
    expect(transit.disruptions).toEqual([city.transit.disruptions[1]]);
    expect(transit.linesOff).toBe(0);
  });
});

test("a stop on a junction group's inner road is refused", () => {
  const { city } = transitTown();
  const stop = stopOf(city.transit, bus(city.transit, '2'));
  const { roadId } = onRoad(stop);
  const inner = city.roads[roadId]!;
  city.junctionGroups = {
    'jg:900': {
      id: 'jg:900',
      nodes: [inner.from, inner.to],
      innerRoads: [roadId],
      signal: null,
      provenance: { source: 'authored' },
    },
  };
  const { transit, warnings } = compiled(city);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatchObject({ code: 'transit_stop_inner_road' });
  expect(transit.lines.filter((line) => line.off.length).map((line) => line.name)).toEqual(['2']);
  expect(transit.stops[transit.index.stop.get(stop.id)!]!.lane).toBe(-1);
});

test.for(['right', 'left'] as const)('a kerb stop compiles on the %s in a %s-hand city', (side) => {
  const { city } = transitTown(side);
  const { transit, compiled: c, warnings } = compiled(city);
  expect(warnings).toEqual([]);
  const stops = transit.stops.filter((stop) => stop.kind === 'road');
  expect(stops).toHaveLength(9);
  for (const stop of stops) {
    const dx = stop.kerb!.x - stop.pos!.x;
    const dy = stop.kerb!.y - stop.pos!.y;
    // Right of the heading, with y pointing south.
    const right = -Math.sin(stop.heading!) * dx + Math.cos(stop.heading!) * dy;
    const half = c.lanes[stop.lane]!.widthM / 2;
    expect(right).toBeCloseTo(side === 'right' ? half : -half, 6);
  }
});

test('TASK-471 a stop past its lane line, which moved after it was placed, stands at the line', () => {
  const { city } = transitTown();
  const before = compiled(city).compiled;
  const at = onRoad(stopOf(city.transit, bus(city.transit, '2')));
  const road = before.roads[before.index.road.get(at.roadId)!]!;
  // The stop's lane, with its line made shorter than the lane as a moved one is (a signal at the
  // road's end node).
  const lane = before.lanes[road.lanes[at.lane]!]!;
  const end = city.nodes[before.nodes[road.to]!.id]!;
  const inbound = Object.values(city.roads).filter((r) => r.to === end.id);
  end.control = 'signal';
  end.signal = {
    offsetS: 0,
    amberS: 3,
    allRedS: 1,
    phases: inbound.map((r) => ({
      durationS: 25,
      groups: Object.values(city.roads)
        .filter((o) => o.from === end.id && o.to !== r.from)
        .map((o) => ({ from: r.id, to: o.id })),
    })),
  };
  at.positionM = lane.lengthM - 0.5;
  const result = compile(city);
  const after = result.ok ? result.compiled : null;
  expect(after, JSON.stringify(result.diagnostics.slice(0, 2))).not.toBeNull();
  const moved = after!.lanes[lane.idx]!;
  expect(moved.stopM).toBeLessThan(at.positionM);
  const stop = after!.transit!.stops.find((s) => s.lane === lane.idx)!;
  expect(stop.positionM).toBe(moved.stopM);
  expect(result.diagnostics.filter((d) => d.code === 'transit_stop_off_lane')).toEqual([]);
});
