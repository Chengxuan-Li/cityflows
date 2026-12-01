import { expect, test } from 'vitest';
import { compile, type CompiledCity } from '../../src/network';
import { transitNetwork } from '../../src/routing/transit';
import type { City } from '../../src/schema';
import { busBlocks } from '../../src/transit/bus-operations';
import { busStreet } from '../sim/bus-riders';
import { withBusPlan } from '../sim/bus-fixtures';
import { railStation } from '../demand/rail-station';
import { transitTown, townPlace } from './transit-town';

// TASK-455: buses in the time-expanded graph of TASK-174.

const built = (city: City): CompiledCity => {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return result.compiled;
};
const withBuses = (compiled: CompiledCity) =>
  transitNetwork(compiled, 1.4, 0.6, {
    transit: compiled.transit!,
    runs: busBlocks(compiled)!.runs,
  })!;
const weights = { ride: 0.5, wait: 1, transferS: 300 };

/** The tram town with a bus down the arterial x = 400, from y = 1200 to the trams at y = 400. */
function town() {
  const city = transitTown();
  const at = (y: number) =>
    Object.values(city.nodes).find(({ pos }) => pos.x === 400 && pos.y === y)!.id;
  const compiled = built(city);
  const lane = (y: number) => {
    const road = Object.values(city.roads).find((r) => r.from === at(y) && r.to === at(y - 100))!;
    return compiled.lanes[compiled.roads[compiled.index.road.get(road.id)!]!.lanes.at(-1)!]!.id;
  };
  return withBusPlan(
    city,
    [8, 8.1, 8.2].map((hour) => ({
      id: `${hour}`,
      departS: hour * 3600,
      start: { laneId: lane(1200), positionM: 50 },
      stops: [{ laneId: lane(800), positionM: 50, dwellS: 10, bay: 'lane' as const }],
      exit: { laneId: lane(500), positionM: 60 },
    })),
  );
}

test('T455 bus then tram, with the change walked', () => {
  const compiled = built(town());
  const net = withBuses(compiled);
  expect(net.stops.map(({ id }) => id)).toEqual(
    expect.arrayContaining(['sp:100', 'sp:101', 'sp:102', 'ts:A0', 'ts:A3', 'ts:B0']),
  );
  const [from, change] = ['sp:100', 'sp:102'].map((id) => net.index.get(id)!);
  const only = (stop: number) =>
    Float64Array.from(net.stops, (_, s) => (s === stop ? 60 : Infinity));
  const plan = net.route(
    {
      departS: 8 * 3600 - 300,
      accessS: only(from!),
      egressS: only(net.index.get('ts:A3')!),
    },
    weights,
  )!;
  expect(plan.rides).toHaveLength(2);
  const [bus, tram] = plan.rides;
  expect(bus).toMatchObject({ run: 'pt:100@28800', fromStop: from, toStop: change });
  expect(net.lines.find(({ route }) => route === bus!.route)).toMatchObject({ kind: 'bus' });
  expect(net.lines.find(({ route }) => route === tram!.route)).toMatchObject({ kind: 'tram' });
  expect(tram!.run).toMatch(/^tram:/);
  expect(net.stops[tram!.toStop]!.id).toBe('ts:A3');
  // Off the bus, over the pavement to the tram, and on.
  const { walkS } = net.transfers[change!]!.find(({ stop }) => stop === tram!.fromStop)!;
  expect(plan.transferWalksS).toEqual([walkS]);
  expect(walkS).toBeGreaterThan(100);
  expect(tram!.boardS).toBeGreaterThanOrEqual(bus!.alightS + walkS);

  // Places reach both.
  const { walkS: reach } = net.placeAccess(townPlace(town(), 'West Park').id);
  expect(reach[net.index.get('ts:A0')!]).toBeLessThan(300);
  expect(Number.isFinite(reach[change!])).toBe(true);

  // A run that will not come is not planned with; the buses do not change the trams' plans.
  const late = net.route(
    {
      departS: 8 * 3600 - 300,
      accessS: only(from!),
      egressS: only(net.index.get('ts:A3')!),
      serves: (run) => run !== 0,
    },
    weights,
  )!;
  expect(late.rides[0]!.run).toBe('pt:101@29160');
  expect(
    net.route(
      {
        departS: 8 * 3600 - 300,
        accessS: only(from!),
        egressS: only(net.index.get('ts:A3')!),
        serves: () => false,
      },
      weights,
    ),
  ).toBeNull();
  const plain = transitNetwork(built(transitTown()))!;
  const query = (n: typeof net) => ({
    departS: 8 * 3600,
    accessS: n.placeAccess(townPlace(town(), 'West Park').id).walkS,
    egressS: n.placeAccess(townPlace(town(), 'Orchard').id).walkS,
  });
  expect(net.route(query(net), weights)!.rides[0]!.run).toBe(
    plain.route(query(plain), weights)!.rides[0]!.run,
  );
});

test('T455 the stop across the street is reached by its own walk', () => {
  const city = busStreet({ west: 400 });
  const compiled = built(city);
  const net = withBuses(compiled);
  const near = net.index.get('sp:101')!;
  const across = net.stops.findIndex(
    ({ id, centre }) => id !== 'sp:101' && Math.abs(centre.x - 320) < 20,
  );
  expect(net.stops[near]!.centre.y).toBeGreaterThan(0);
  expect(net.stops[across]!.centre.y).toBeLessThan(0);
  const pavement = (stop: number) => {
    const { position } = net.stops[stop]!.access[0]!;
    return 'link' in position ? compiled.walk.links[position.link]! : null;
  };
  expect(pavement(near)!.side).toBe('right');
  expect(pavement(across)!.road).not.toBe(pavement(near)!.road);
  expect(net.stops[across]!.access[0]!.point.y).toBeLessThan(0);
  // Eight metres apart, with the nearest crossing at the junction.
  const homes = Object.values(city.places).find(({ name }) => name === 'Homes')!;
  const { walkS } = net.placeAccess(homes.id);
  expect(walkS[near]).toBeLessThan(120);
  expect(walkS[across]! - walkS[near]!).toBeGreaterThan(300);
  expect(
    net.transfers[near]!.find(({ stop }) => stop === across)?.walkS ?? Infinity,
  ).toBeGreaterThan(300);
});

test('T455 a bus stop is not an S-Bahn station', () => {
  const bus = withBuses(built(busStreet()));
  for (const stop of bus.stops) {
    expect(stop).toMatchObject({ kind: 'bus', station: null });
    expect(stop.access).toHaveLength(1);
  }
  expect(bus.lines).toEqual([
    expect.objectContaining({ kind: 'bus', route: 0, name: 'Bus 400 to sp:104' }),
  ]);
  expect(bus.table.routes).toEqual([]);

  // The kind is the stop's, not its id's.
  const { city } = railStation();
  expect(transitNetwork(built(city))!.stops).toMatchObject([{ id: 'rp:1', kind: 'sbahn' }]);
  expect(transitNetwork(built(transitTown()))!.stops.map(({ kind }) => kind)).toEqual(
    Array<string>(7).fill('tram'),
  );
  const both = withBuses(built(town()));
  expect(Object.fromEntries(both.stops.map(({ id, kind }) => [id, kind]))).toMatchObject({
    'ts:A0': 'tram',
    'sp:100': 'bus',
  });

  // Without the bus service the plan is no part of it.
  const plan = transitNetwork(built(town()))!;
  expect(plan.stops.every(({ kind }) => kind === 'tram')).toBe(true);
  expect(transitNetwork(built(busStreet()))).toBeNull();
});
