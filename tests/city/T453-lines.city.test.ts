import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import { extractFile, openBundled, realPlaceBuilds } from '../../bench/bundled-cities';
import { applyPatch } from '../../src/editor/patch';
import { nearestOnPolyline } from '../../src/geo/polyline';
import { lonLatToLocal } from '../../src/geo/projection';
import { importBusStops } from '../../src/importers/osm/bus-stops';
import { parseOsm, type OsmData } from '../../src/importers/osm/parse';
import { compile, type CompiledCity } from '../../src/network';
import { createWays } from '../../src/network/transit';
import { createRouteProvider, freeFlowLinkCosts } from '../../src/routing';
import type { City } from '../../src/schema';
import { generate, type GeneratedLines } from '../../src/transit/generate';
import { limit } from '../timeouts';

// TASK-453: the bus lines of seed 1 over the stops the importer reads (TASK-451), in the ten cities
// as they are bundled. The archives hold no stops before phase 2.

/** Lines, and the hubs no line calls at. TASK-421's generator had 30 lines (Heathrow 6) and has 31
 * on these archives (Heathrow 7). 29 are left, since TASK-451 refuses a stop where the bus would
 * stand in a junction group:
 * - Freiburg 1, not 2: Faulerstraße, on both lines, is refused; the second is left, without it.
 * - Lübeck 3, not 4: line 4 called at Fackenburger Allee, on an inner road, where the compile refuses
 *   a stop too.
 * - York 4 as before, but lines 1 and 3 are others: St Denys' Road, on line 1, is refused.
 * - Heathrow 7, not 6: the fork fix (TASK-431) has five more stops and so a line to Heathrow Central.
 * The other cities are as TASK-421 had them; Boston's refused stop was on no line. */
const expected: Record<string, [lines: number, hubsWithout: Record<string, string>]> = {
  freiburg: [1, { 'Freiburg ZOB': 'no_route' }],
  munich: [1, {}],
  sindelfingen: [
    0,
    {
      'Sindelfingen Mercedes-Benz Hst. B': 'no_route',
      'Mercedes-Benz Hst. K': 'no_route',
    },
  ],
  philadelphia: [3, {}],
  luebeck: [3, { Fleischhauerstraße: 'no_route', Koberg: 'no_route' }],
  york: [4, { 'Museum Street': 'no_route' }],
  'london-city-airport': [2, {}],
  heathrow: [7, { 'Heathrow Airport Terminal 3': 'too_long' }],
  'zurich-airport': [4, {}],
  'boston-logan': [
    4,
    { 'MBTA Station - Airport': 'no_route', 'Maverick St @ Lawson St': 'no_route' },
  ],
};
const leftHand = ['york', 'london-city-airport', 'heathrow'];

function compiledOf(city: City) {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return result;
}

const counts: Record<string, number> = {};

describe.for(Object.keys(expected))('%s', (id) => {
  let data: OsmData;
  let city: City;
  let compiled: CompiledCity;
  let warnings: string[];
  let made: GeneratedLines;
  beforeAll(async () => {
    const bare = (await openBundled(id)).city;
    const parsed = parseOsm(readFileSync(extractFile(id), 'utf8'));
    if (typeof parsed === 'string') throw new Error(parsed);
    data = parsed;
    importBusStops(bare, data, compiledOf(bare).compiled);
    made = generate(bare, 1);
    const { transit, nextId } = made;
    city = applyPatch(bare, { set: {}, remove: {}, transit, nextId });
    const result = compiledOf(city);
    ({ compiled } = result);
    counts[id] = compiled.transit!.lines.length;
    warnings = result.diagnostics
      .filter(({ code }) => code.startsWith('transit_'))
      .map(({ message }) => message);
  }, limit(600_000));

  test('its lines and the hubs without one', () => {
    const [lines, without] = expected[id]!;
    expect(Object.keys(city.transit!.lines)).toHaveLength(lines);
    expect(made.reason).toBe(lines ? null : 'no_line_possible');
    const alone = made.hubs.filter((hub) => !hub.lines.length);
    expect(Object.fromEntries(alone.map(({ name, reason }) => [name, reason]))).toEqual(without);
  });

  test('every leg is a legal bus route without a U-turn', () => {
    expect(warnings).toEqual([]);
    const transit = compiled.transit!;
    expect(transit.linesOff).toBe(0);
    const { roads, lanes, movements } = compiled;
    const ways = createWays(compiled);
    const first = compiled.connectors.length;
    const stopped: CompiledCity = {
      ...compiled,
      connectors: [
        ...compiled.connectors,
        ...transit.stops.map((stop, i) => ({
          idx: first + i,
          id: stop.id,
          place: -1,
          lane: Math.max(0, stop.lane),
          positionM: stop.positionM,
          direction: 'both' as const,
          throughputPerMin: 0,
        })),
      ],
    };
    const provider = createRouteProvider();
    const costs = freeFlowLinkCosts(compiled);
    const join = (way: number[]) =>
      way.slice(1).map((road, i) => movements[ways.next(way[i]!).get(road)!]!);
    const inGroup = (road: number) => roads[road]!.group !== undefined;
    for (const line of Object.values(city.transit!.lines))
      for (const spec of line.patterns) {
        const pattern = transit.patterns[transit.index.pattern.get(spec.id)!]!;
        const driven = pattern.legs.flatMap((leg, i) => leg.roads.slice(i ? 1 : 0));
        expect(spec.path).toEqual({ kind: 'roads', roads: driven.map((road) => roads[road]!.id) });
        pattern.legs.forEach((leg, i) => {
          const [from, to] = [pattern.stops[i]!.stop, pattern.stops[i + 1]!.stop];
          const { lane, positionM } = transit.stops[from]!;
          const route = provider.route(stopped, costs, {
            fromLane: lane,
            fromPosM: positionM,
            toConnector: first + to,
            vehicleClass: 'bus',
            desiredSpeedFactor: 1,
            noise: 0,
            seed: 0,
          });
          expect(route.ok, `${line.name}: ${transit.stops[from]!.name}`).toBe(true);
          for (const movement of join(leg.roads)) expect(movement.turn).not.toBe('uturn');
          expect([leg.roads[0], leg.roads.at(-1)]).toEqual(
            [from, to].map((stop) => lanes[transit.stops[stop]!.lane]!.road),
          );
        });
        expect(pattern.turn).toBeDefined();
        for (const { roads: way } of pattern.turn!.legs)
          for (const movement of join(way))
            if (movement.turn === 'uturn')
              expect(compiled.nodes[movement.node]!.group).toBeUndefined();
        for (const { stop } of pattern.stops)
          expect(inGroup(lanes[transit.stops[stop]!.lane]!.road)).toBe(false);
      }
  });

  test.runIf(leftHand.includes(id))('its stops are on the left kerb of their path', () => {
    const transit = compiled.transit!;
    const poles = new Map(
      data.node
        .filter((n) => n.tag.highway === 'bus_stop' && n.tag.public_transport !== 'stop_position')
        .map((n) => [n.id, n]),
    );
    expect(compiled.drivingSide).toBe('left');
    let seen = 0;
    for (const pattern of transit.patterns)
      pattern.stops.forEach(({ stop }, i) => {
        // The road the bus is on as it calls, and its outermost lane to the left a bus may use.
        const road = i ? pattern.legs[i - 1]!.roads.at(-1)! : pattern.legs[0]!.roads[0]!;
        const kerb = compiled.roads[road]!.lanes.find((lane) =>
          compiled.lanes[lane]!.allowed.includes('bus'),
        )!;
        const { id, lane } = transit.stops[stop]!;
        expect(lane, id).toBe(kerb);
        const spec = city.transit!.stops[id]!;
        if (spec.provenance?.inferred?.includes('platform')) return;
        for (const osmId of spec.osmIds!) {
          const pole = poles.get(osmId);
          if (!pole) continue;
          const p = lonLatToLocal(city.geo!, pole);
          const { point, direction } = nearestOnPolyline(compiled.lanes[kerb]!.polyline, p);
          // Left of travel is (dy, -dx): y points south.
          const left = (p.x - point.x) * direction.y - (p.y - point.y) * direction.x;
          expect(left, id).toBeGreaterThan(0);
          seen++;
        }
      });
    expect(seen).toBeGreaterThan(10);
  });
});

test('the ten cities give 29 lines, none in Sindelfingen', () => {
  expect(Object.keys(counts).sort()).toEqual(Object.keys(realPlaceBuilds).sort());
  expect(Object.values(counts).reduce((sum, lines) => sum + lines, 0)).toBe(29);
  expect(counts.sindelfingen).toBe(0);
});
