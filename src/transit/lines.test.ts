import { expect, test } from 'vitest';
import { defaultScenario } from '../fixtures/scenarios';
import { town } from '../fixtures/town';
import { createGeoReference, localToLonLat } from '../geo/projection';
import { compile, type CompiledCity } from '../network';
import { createRouteProvider, freeFlowLinkCosts } from '../routing';
import {
  importBusStops,
  readBusStops,
  type BusStop,
  type BusStopReading,
} from '../importers/osm/bus-stops';
import {
  busLineCityInput,
  generateBusLines,
  headwayWindows,
  planStops,
  type LineStop,
} from './lines';

const ref = createGeoReference({ lon: 7.85, lat: 48 });

/** The town with bus stops on both sides of its arterials, every 300 m. */
function townStops() {
  const city = town();
  const [nw, se] = [
    { x: -300, y: -300 },
    { x: 2000, y: 2000 },
  ].map((p) => localToLonLat(ref, p));
  city.geo = {
    ...ref,
    bbox: [nw!.lon, se!.lat, se!.lon, nw!.lat],
    source: {
      kind: 'osm',
      snapshotDate: null,
      attribution: '',
      importerVersion: '1',
      inferredCount: 0,
    },
  };
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const node = [];
  let id = 1;
  for (const line of [400, 800, 1200])
    for (let along = 150; along < 1700; along += 300)
      for (const [x, y, name] of [
        [along, line + 11, `E${line} ${along}`],
        [along + 20, line - 11, `E${line} ${along}`],
        [line + 11, along, `S${line} ${along}`],
        [line - 11, along + 20, `S${line} ${along}`],
      ] as const)
        node.push({
          id: id++,
          ...localToLonLat(ref, { x, y }),
          tag: { highway: 'bus_stop', name },
        });
  const data = { node, way: [], relation: [] };
  return {
    city,
    compiled: result.compiled,
    data,
    reading: readBusStops(data, city, result.compiled),
  };
}

const { city, compiled, data, reading } = townStops();
const demand = defaultScenario('town').demand;
const generate = (seed: number) =>
  generateBusLines({
    compiled,
    stops: reading.stops,
    places: reading.places,
    ...busLineCityInput(city, demand),
    seed,
  });
const plan = generate(1);
const stopOf = (id: string) => reading.stops.find((s) => s.id === id)!;

function withStops(of: CompiledCity, { stops }: BusStopReading): CompiledCity {
  const first = of.connectors.length;
  const connectors = stops.map((s, i) => ({
    idx: first + i,
    id: s.id,
    place: -1,
    lane: s.lane,
    positionM: s.at.positionM,
    direction: 'both' as const,
    throughputPerMin: 0,
  }));
  return { ...of, connectors: [...of.connectors, ...connectors] };
}

test('the same seed gives the same bytes, and the input is left as it was', () => {
  const before = JSON.stringify([reading, compiled.connectors, compiled.movements]);
  expect(JSON.stringify(generate(1))).toBe(JSON.stringify(plan));
  expect(JSON.stringify([reading, compiled.connectors, compiled.movements])).toBe(before);
  const fresh = townStops();
  expect(JSON.stringify(fresh.reading)).toBe(JSON.stringify(reading));
});

test("the plan's stops are the reading's, where a bus can serve them", () => {
  const saved = structuredClone(city);
  importBusStops(saved, data, compiled);
  const read = () => {
    const result = compile(saved);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    return planStops(saved, result.compiled);
  };
  const { stops, places } = read();
  const serial = (stop: LineStop | BusStop) => ({ ...stop, id: '', opposite: null, pos: null });
  const plain = (stop: LineStop) => ({ ...stop, heading: null });
  expect(stops.map((s) => plain(serial(s)))).toEqual(reading.stops.map((s) => plain(serial(s))));
  stops.forEach(({ heading }, i) => {
    expect(heading.x).toBeCloseTo(reading.stops[i]!.heading.x, 9);
    expect(heading.y).toBeCloseTo(reading.stops[i]!.heading.y, 9);
  });
  expect(places).toEqual(reading.places);

  const [first, second] = Object.values(saved.transit!.stops);
  first!.at = { kind: 'unused', pos: { x: 0, y: 0 }, reason: 'junction_group' };
  if (second!.at.kind === 'road') second!.at.positionM = 5000;
  expect(read().stops.map(({ id }) => id)).toEqual(stops.slice(2).map(({ id }) => id));
});

test('the seed only breaks near ties: other seeds serve as many people', () => {
  const people = (p: typeof plan) => p.lines.reduce((sum, l) => sum + l.stats.people, 0);
  for (const seed of [2, 3]) expect(people(generate(seed))).toBeGreaterThan(0.7 * people(plan));
});

test('lines run both ways over legal bus routes, each place once', () => {
  expect(plan.lines.length).toBeGreaterThan(2);
  const served = withStops(compiled, reading);
  const provider = createRouteProvider();
  const costs = freeFlowLinkCosts(compiled);
  for (const line of plan.lines) {
    for (const pattern of line.patterns) {
      const places = pattern.stops.map((s) => stopOf(s.stop).place);
      expect(new Set(places).size).toBe(places.length);
      expect(pattern.legs.map((l) => l.from)).toEqual(
        pattern.stops.slice(0, -1).map((s) => s.stop),
      );
      expect(pattern.legs.map((l) => l.to)).toEqual(pattern.stops.slice(1).map((s) => s.stop));
      for (const leg of pattern.legs) {
        const from = stopOf(leg.from);
        const route = provider.route(served, costs, {
          fromLane: from.lane,
          fromPosM: from.at.positionM,
          toConnector: served.connectors.findIndex((c) => c.id === leg.to),
          vehicleClass: 'bus',
          desiredSpeedFactor: 1,
          noise: 0,
          seed: 0,
        });
        expect(route.ok).toBe(true);
        const roads = leg.roads.map((id) => compiled.roads[compiled.index.road.get(id)!]!);
        roads.slice(1).forEach((to, i) => {
          const movements = compiled.movements.filter(
            (m) =>
              m.turn !== 'uturn' &&
              roads[i]!.lanes.includes(m.fromLane) &&
              to.lanes.includes(m.toLane) &&
              compiled.lanes[m.toLane]!.allowed.includes('bus'),
          );
          expect(movements.length).toBeGreaterThan(0);
        });
      }
    }
    // The way back is the other side of the same streets here, with stops of its own.
    const [there, back] = line.patterns.map((p) => new Set(p.stops.map((s) => s.stop)));
    expect([...there!].filter((s) => back!.has(s)).length).toBeLessThan(there!.size / 2);
  }
});

test('a place the buses cannot get back from is on no line', () => {
  // Every road out of the corner of the first stops is closed to buses.
  const closed = structuredClone(city);
  for (const road of Object.values(closed.roads))
    if (closed.nodes[road.from]!.pos.x < 700)
      road.lanes = road.lanes.map((lane) => ({ ...lane, allowed: ['car'] }));
  const result = compile(closed);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const cut = generateBusLines({
    compiled: result.compiled,
    stops: reading.stops,
    places: reading.places,
    ...busLineCityInput(closed, demand),
    seed: 1,
  });
  expect(cut.unreachable.length).toBeGreaterThan(0);
  const used = cut.lines.flatMap((l) => l.patterns.flatMap((p) => p.stops.map((s) => s.stop)));
  expect(used.length).toBeGreaterThan(0);
  for (const id of used) expect(stopOf(id).point.x).toBeGreaterThan(690);
});

test('headways follow the hours of travel and cover 05:00 to 24:00', () => {
  const { hourWeights } = busLineCityInput(city, demand);
  const windows = headwayWindows(hourWeights, 5000);
  expect(windows[0]!.fromS).toBe(5 * 3600);
  expect(windows.at(-1)!.toS).toBe(24 * 3600);
  windows.slice(1).forEach((w, i) => expect(w.fromS).toBe(windows[i]!.toS));
  const at = (hour: number) =>
    windows.find((w) => w.fromS <= hour * 3600 && hour * 3600 < w.toS)!.headwayS;
  expect(at(7)).toBe(900);
  expect(at(12)).toBe(1800);
  expect(at(17)).toBe(900);
  expect(headwayWindows(hourWeights, 20000).some((w) => w.headwayS === 600)).toBe(true);
});

test('passengers count at the terminals by the schedule, if asked for', () => {
  const square = (x: number) => [
    [
      { x, y: 0 },
      { x: x + 10, y: 0 },
      { x: x + 10, y: 10 },
      { x, y: 10 },
    ],
  ];
  const stands = [5, 8, 20, 1005].map((x, i) => [
    `st:${i}`,
    { id: `st:${i}`, kind: i === 1 ? 'cargo' : 'contact', pos: { x, y: 40 } },
  ]);
  const airport = {
    icao: 'EGLC', // 150 movements a day
    terminals: { 'tm:1': { rings: square(0) }, 'tm:2': { rings: square(1000) } },
    stands: Object.fromEntries(stands) as object,
  } as unknown as NonNullable<typeof city.airport>;
  const people = (perMovement?: number, icao = 'EGLC') =>
    busLineCityInput({ ...city, airport: { ...airport, icao } }, demand, perMovement).people;
  const none = people();
  expect(none).toEqual(busLineCityInput(city, demand).people);
  expect(people(60).slice(none.length)).toEqual([
    { pos: { x: 5, y: 5 }, count: 6000 },
    { pos: { x: 1005, y: 5 }, count: 3000 },
  ]);
  expect(people(60, 'XXXX')).toEqual(none);
});
