import { expect, test } from 'vitest';
import { applyPatch } from '../editor/patch';
import { busTown } from '../fixtures/bus-town';
import type { OsmData } from '../importers/osm/parse';
import { compile } from '../network';
import type { City } from '../schema';
import { generate } from './generate';
import { readBusRoutes } from './osm-routes';

const relation = (id: number, refs: number[], tag: Record<string, string>) => ({
  id,
  member: refs.map((ref) => ({ type: 'node', ref, role: 'platform' })),
  tag: { type: 'route', route: 'bus', ...tag },
});

test('a bus route of the map is a line over its stops, which a later generation keeps', () => {
  const city = busTown();
  Object.values(city.transit.stops).forEach((stop, i) => {
    stop.osmIds = [1000 + i, 2000 + i];
  });
  const plain = generate(city, 1);
  const [line] = Object.values(plain.transit.set.lines!);
  const [there, back] = line!.patterns.map(({ stops }) => stops.map(({ stop }) => stop));
  const ids = Object.keys(city.transit.stops);
  // Of each stop the pole and the stop position.
  const refs = (stops: string[]) =>
    stops.flatMap((id) => [2000 + ids.indexOf(id), 1000 + ids.indexOf(id)]);
  const data: OsmData = {
    node: [],
    way: [],
    relation: [
      relation(7, refs(there!), { ref: 'X9', colour: '#AA0000', interval: '00:20' }),
      relation(8, refs(back!), { ref: 'X9' }),
      relation(9, refs(there!), { ref: 'X10' }), // one way only
      relation(10, refs(there!), { ref: 'T1', route: 'tram' }),
    ],
  };
  const routes = readBusRoutes(data, city);
  expect(routes.map(({ name }) => name)).toEqual(['X9']);
  const made = generate(city, 1, { routes });
  const mapped = Object.values(made.transit.set.lines!).find(({ name }) => name === 'X9')!;
  expect(mapped).toMatchObject({
    color: '#aa0000',
    provenance: { source: 'osm', osmIds: [7, 8] },
    patterns: [
      { stops: there!.map((stop) => ({ stop })), service: { windows: [{ headwayS: 1200 }] } },
      { stops: back!.map((stop) => ({ stop })) },
    ],
  });
  expect(made.droppedRoutes).toEqual([]);
  // The made-up line over the same streets is not there besides.
  const same = (stops: { stop: string }[]) =>
    stops.map(({ stop }) => stop).join() === there!.join();
  const lines = Object.values(made.transit.set.lines!);
  expect(lines.filter(({ patterns }) => same(patterns[0]!.stops))).toEqual([mapped]);

  const { transit, nextId } = made;
  const saved: City = applyPatch(city, { set: {}, remove: {}, transit, nextId });
  expect(compile(saved).diagnostics.filter(({ code }) => code.startsWith('transit_'))).toEqual([]);
  expect(generate(saved, 1).transit).toEqual({ set: {}, remove: {} });
  expect(generate(saved, 1, { routes }).transit).toEqual({ set: {}, remove: {} });
  // One direction has no stop here.
  const cut = [{ ...routes[0]!, directions: [routes[0]!.directions[0], [['sp:0'], ['sp:0']]] }];
  expect(generate(city, 1, { routes: cut as typeof routes }).droppedRoutes).toMatchObject([
    { name: 'X9' },
  ]);
});
