import { beforeAll, describe, expect, test } from 'vitest';
import {
  extractOf,
  hasRegionData,
  localPlace,
  openBundled,
  realPlaceBuilds,
} from '../../bench/bundled-cities';
import { applyPatch } from '../../src/editor/patch';
import { nearestOnPolyline } from '../../src/geo/polyline';
import { lonLatToLocal } from '../../src/geo/projection';
import { parseOsm, type OsmData } from '../../src/importers/osm/parse';
import { compile, type CompiledCity } from '../../src/network';
import { createWays } from '../../src/network/transit';
import { openProject } from '../../src/project/open';
import { saveProject } from '../../src/project/save';
import type { Project } from '../../src/project/types';
import { createRouteProvider, freeFlowLinkCosts } from '../../src/routing';
import { vehicleClasses, type City, type Scenario } from '../../src/schema';
import { generate, type GeneratedLines } from '../../src/transit/generate';
import { operationsPlanSchema } from '../../src/schema/transit.schema';
import { generateRailLines } from '../../src/transit/rail-operations';
import { readBusRoutes } from '../../src/transit/osm-routes';
import { limit } from '../timeouts';

// TASK-453: the bus lines of seed 1 over the stops the importer reads (TASK-451), as the archives of
// the ten cities hold them. No extract has a bus route relation.

/** Lines, and the hubs no line calls at with the reason. TASK-421's generator had 30 lines on the
 * stops of its reading; TASK-451 refuses a stop where the bus would stand in a junction group. Phase
 * 2 had 29 lines, phase 3 has 32:
 * - Freiburg 1: Faulerstraße is refused. From the ZOB `routing` has no way out (`lane_infeasible`:
 *   its exits are roads of a few metres).
 * - Lübeck 4, not 3: hub floor, Fleischhauerstraße and Koberg, which one-way streets leave to one
 *   direction.
 * - York 5, not 4: hub floor, Museum Street, over streets of the others (86%).
 * - Heathrow 6, not 7: line 7 to the central area drove private airside roads. The extract ends short
 *   of its public way in, the tunnel from the north, but for gateways.
 * - Boston 6, not 4: hub floor, MBTA Airport station (a bus gets there only by a gateway) and
 *   Maverick Street (a dead end, where it turns round).
 * The other cities are as they were. TASK-523 adds Lübeck and surroundings, 8 lines (40 in all). */
const expected: Record<string, [lines: number, hubsWithout: Record<string, string>]> = {
  freiburg: [1, { 'Freiburg ZOB': 'no_way_out' }],
  munich: [1, {}],
  sindelfingen: [
    0,
    {
      'Sindelfingen Mercedes-Benz Hst. B': 'no_route',
      'Mercedes-Benz Hst. K': 'no_way_in',
    },
  ],
  philadelphia: [3, {}],
  luebeck: [4, {}],
  york: [5, {}],
  'london-city-airport': [2, {}],
  heathrow: [
    6,
    {
      'Heathrow Airport Central Bus Station': 'private_roads',
      'Heathrow Airport Terminal 3': 'private_roads',
    },
  ],
  'zurich-airport': [4, {}],
  'boston-logan': [6, {}],
  // Land cover's test place (2026-12-12), held out of the panel: two lines through Wulfsdorf.
  'luebeck-wulfsdorf': [2, {}],
  'luebeck-region': [8, {}],
};
const bus = vehicleClasses.indexOf('bus');
const leftHand = ['york', 'london-city-airport', 'heathrow'];

function compiledOf(city: City) {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return result;
}

const counts: Record<string, number> = {};

describe.for(Object.keys(expected).filter(localPlace))('%s', (id) => {
  let data: OsmData;
  let city: City;
  let compiled: CompiledCity;
  let warnings: string[];
  let made: GeneratedLines;
  let project: Project;
  let demand: Scenario['demand'];
  let again: City;
  /** The bus lines; TASK-454's rail lines are in T454-rail-lines.city.test.ts. */
  const busLines = () => Object.values(city.transit!.lines).filter(({ mode }) => mode === 'bus');
  const busPatterns = () =>
    compiled.transit!.patterns.filter(({ line }) => compiled.transit!.lines[line]!.mode === 'bus');
  beforeAll(async () => {
    project = await openBundled(id);
    ({ city } = project);
    demand = project.scenarios[0]!.demand;
    const parsed = parseOsm(extractOf(id));
    if (typeof parsed === 'string') throw new Error(parsed);
    data = parsed;
    const mapped = Object.entries(city.transit!.stops).filter(
      ([, { at }]) => at.kind === 'road' || at.kind === 'unused',
    );
    const stops = Object.fromEntries(mapped);
    const { vehicleTypes, lines } = city.transit!;
    const ids = Object.values(lines).flatMap(({ id, patterns }) => [
      id,
      ...patterns.map((p) => p.id),
    ]);
    const bare: City = {
      ...city,
      transit: { ...city.transit!, stops, lines: {}, vehicleTypes: {} },
      nextId: Math.min(
        city.nextId,
        ...[...ids, ...Object.keys(vehicleTypes), ...Object.keys(city.transit!.stops)]
          .filter((key) => !(key in stops))
          .map((key) => Number(key.slice(3))),
      ),
    };
    made = generate(bare, 1, { demand });
    const { transit, nextId } = made;
    again = applyPatch(bare, { set: {}, remove: {}, transit, nextId });
    const rail = generateRailLines(again);
    again = applyPatch(again, {
      set: {},
      remove: {},
      transit: rail.transit,
      nextId: rail.nextId,
    });
    const result = compiledOf(city);
    ({ compiled } = result);
    counts[id] = busLines().length;
    warnings = result.diagnostics
      .filter(({ code }) => code.startsWith('transit_'))
      .map(({ message }) => message);
  }, limit(600_000));

  test('its lines and the hubs without one', () => {
    const [lines, without] = expected[id]!;
    expect(busLines()).toHaveLength(lines);
    expect(made.reason).toBe(lines ? null : 'no_line_possible');
    const alone = made.hubs.filter((hub) => !hub.lines.length);
    expect(Object.fromEntries(alone.map(({ name, reason }) => [name, reason]))).toEqual(without);
  });

  test(
    'the archive holds what its seed gives, and a second generation changes nothing',
    () => {
      // In the order a saved project has (the rail vehicle types are written in another).
      const saved = operationsPlanSchema.parse(again.transit);
      expect(JSON.stringify(saved)).toBe(JSON.stringify(city.transit));
      expect(again.nextId).toBe(city.nextId);
      expect(generate(city, 1, { compiled, demand })).toMatchObject({
        transit: { set: {}, remove: {} },
        nextId: city.nextId,
      });
      for (const { provenance } of Object.values(city.transit!.vehicleTypes))
        expect(provenance?.inferred).toEqual(expect.arrayContaining(['seats', 'places']));
    },
    limit(600_000),
  );

  test('its extract maps no bus route', () => {
    expect(readBusRoutes(data, city)).toEqual([]);
    expect(data.relation.filter(({ tag }) => tag.type === 'route')).toEqual([]);
  });

  test(
    'saved and opened again, the plan has the same bytes',
    async () => {
      const opened = await openProject(await saveProject(project));
      if (!opened.ok) throw new Error(opened.error);
      expect(JSON.stringify(opened.project.city.transit)).toBe(JSON.stringify(city.transit));
    },
    limit(600_000),
  );

  test(
    'every leg is a legal bus route without a U-turn',
    () => {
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
      for (const line of busLines())
        for (const spec of line.patterns) {
          const pattern = transit.patterns[transit.index.pattern.get(spec.id)!]!;
          const driven = pattern.legs.flatMap((leg, i) => leg.roads.slice(i ? 1 : 0));
          expect(spec.path).toEqual({
            kind: 'roads',
            roads: driven.map((road) => roads[road]!.id),
          });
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
          // No private road but a stop's own, and none of the ten has a stop on one.
          for (const road of [...driven, ...pattern.turn!.legs.flatMap((leg) => leg.roads)])
            expect(['yes', 'destination'], `${line.name}: ${roads[road]!.id}`).toContain(
              roads[road]!.access[bus],
            );
          for (const { stop } of pattern.stops)
            expect(inGroup(lanes[transit.stops[stop]!.lane]!.road)).toBe(false);
        }
    },
    limit(600_000),
  );

  test.runIf(leftHand.includes(id))('its stops are on the left kerb of their path', () => {
    const transit = compiled.transit!;
    const poles = new Map(
      data.node
        .filter((n) => n.tag.highway === 'bus_stop' && n.tag.public_transport !== 'stop_position')
        .map((n) => [n.id, n]),
    );
    expect(compiled.drivingSide).toBe('left');
    let seen = 0;
    for (const pattern of busPatterns())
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

test('the ten cities, the land cover test place and Lübeck and surroundings give 42 lines, none in Sindelfingen', () => {
  expect(Object.keys(counts).sort()).toEqual(
    Object.keys(realPlaceBuilds).filter(localPlace).sort(),
  );
  expect(Object.values(counts).reduce((sum, lines) => sum + lines, 0)).toBe(
    hasRegionData ? 42 : 34,
  );
  expect(counts.sindelfingen).toBe(0);
});
