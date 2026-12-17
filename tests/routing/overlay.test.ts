import { describe, expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { town } from '../../src/fixtures/town';
import { compile, type CompiledCity } from '../../src/network';
import { partitionCells } from '../../src/network/cells';
import {
  createOverlayRouteProvider,
  createRouteProvider,
  freeFlowLinkCosts,
  type LinkCosts,
  type RouteRequest,
  type RouteResult,
} from '../../src/routing';
import type { City, Road } from '../../src/schema';

// Traffic cells, phase 1: the overlay router (src/routing/overlay.ts) returns routes of the plain
// search's least cost, with turn penalties, access zones, delivery roads and a corridor.

function compiledOf(city: City): CompiledCity {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return result.compiled;
}

/** A 7 x 4 grid of two-way streets 150 m apart, a signal at (450, 150), a motorway pair north of
 * it with ramps at x = 150 and x = 750, places on the edges; a destination-only pocket, a private
 * street and a delivery street. */
function corridorGrid(): City {
  const { city, node, road, street, place, signal } = buildCity('Grid and motorway', 7);
  const grid = Array.from({ length: 4 }, (_, y) =>
    Array.from({ length: 7 }, (_, x) => node(150 * x, 150 * y)),
  );
  const streets = new Map<string, [Road, Road]>();
  for (const [y, row] of grid.entries())
    for (const [x, here] of row.entries())
      for (const [dx, dy] of [
        [1, 0],
        [0, 1],
      ] as const) {
        const there = grid[y + dy]?.[x + dx];
        if (!there) continue;
        streets.set(
          `${x},${y},${dx ? 'h' : 'v'}`,
          street(here, there, y === 1 && dy === 0 ? 2 : 1),
        );
      }
  const centre = grid[1]![3]!;
  const arm = (key: string, inward: 0 | 1): [Road, Road] => {
    const [a, b] = streets.get(key)!;
    return inward ? [a, b] : [b, a];
  };
  signal(centre, [arm('2,1,h', 1), arm('3,1,h', 0), arm('3,0,v', 1), arm('3,1,v', 0)]);
  const east = [node(-150, -200), node(150, -200), node(750, -200), node(1050, -200)];
  const west = [node(1050, -230), node(750, -230), node(150, -230), node(-150, -230)];
  for (const line of [east, west])
    for (let i = 1; i < line.length; i++)
      road(line[i - 1]!, line[i]!, { roadClass: 'motorway', speedKmh: 110, lanes: 2 });
  road(grid[0]![1]!, east[1]!, { roadClass: 'ramp', speedKmh: 60 });
  road(east[2]!, grid[0]![5]!, { roadClass: 'ramp', speedKmh: 60 });
  road(grid[0]![5]!, west[1]!, { roadClass: 'ramp', speedKmh: 60 });
  road(west[2]!, grid[0]![1]!, { roadClass: 'ramp', speedKmh: 60 });
  // Places on the outer streets, each with a way in and a way out.
  const edge = ['0,0,v', '6,0,v', '0,2,v', '6,2,v', '2,3,h', '4,3,h', '3,0,h'];
  for (const [i, key] of edge.entries()) {
    const [a, b] = streets.get(key)!;
    place(`P${i}`, i % 2 ? 'work' : 'residential', city.nodes[a.from]!.pos, [
      { road: a, direction: 'in', positionM: 60 },
      { road: b, direction: 'out', positionM: 60 },
    ]);
  }
  for (const key of ['4,2,h', '4,2,v'])
    for (const r of streets.get(key)!) r.access = { all: 'destination' };
  for (const r of streets.get('1,2,v')!) r.access = { car: 'private' };
  for (const r of streets.get('5,1,v')!) r.access = { all: 'delivery' };
  return city;
}

/** A road's time scaled by a fixed pseudo-random factor in [1, 2) (a congested network). */
function congested(compiled: CompiledCity, version: number): LinkCosts {
  const base = freeFlowLinkCosts(compiled).roadTravelTimeS;
  return {
    roadTravelTimeS: base.map((t, r) => t * (1 + (((r * 2654435761) >>> 0) % 1000) / 1000)),
    version,
  };
}

/** Requests from the start of lanes cars may use to every way in, about `REQUESTS` of them
 * (every lane on the small fixtures). */
const REQUESTS = 1500;
function requests(compiled: CompiledCity, extra: Partial<RouteRequest> = {}): RouteRequest[] {
  const out: RouteRequest[] = [];
  const ins = compiled.connectors.filter((connector) => connector.direction !== 'out');
  const lanes = compiled.lanes.filter((lane) => lane.allowed.includes('car'));
  const stride = Math.max(1, Math.ceil((ins.length * lanes.length) / REQUESTS));
  for (const [i, connector] of ins.entries()) {
    for (let k = i % stride; k < lanes.length; k += stride) {
      const lane = lanes[k]!;
      out.push({
        fromLane: lane.idx,
        fromPosM: 0,
        toConnector: connector.idx,
        vehicleClass: 'car',
        desiredSpeedFactor: 1,
        noise: 0,
        seed: 1,
        ...extra,
      });
    }
  }
  return out;
}

const summary = (result: RouteResult) =>
  result.ok ? `ok ${result.route.costS.toFixed(6)}` : result.reason;

function expectSameCosts(a: RouteResult[], b: RouteResult[]) {
  expect(b.length).toBe(a.length);
  let routed = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.ok && y.ok) {
      expect(Math.abs(y.route.costS - x.route.costS)).toBeLessThanOrEqual(1e-9 * x.route.costS);
      routed++;
    } else expect(summary(y)).toBe(summary(x));
  }
  expect(routed).toBeGreaterThan(0);
}

const fixtures: [string, () => City, number][] = [
  ['the 5 x 5 grid', () => grid5x5(), 0.4],
  ['the town', () => town(), 1],
  ['a grid with a motorway, zones and delivery', corridorGrid, 2],
];

describe.each(fixtures)('%s', (_, city, targetLaneKm) => {
  const compiled = compiledOf(city());

  test('is cut into several cells', () => {
    const partition = partitionCells(compiled, { targetLaneKm });
    expect(partition.levels[0]!.count).toBeGreaterThan(3);
  });

  for (const purpose of ['private', 'delivery'] as const)
    test(`routes ${purpose} trips at the plain search's least cost, free and congested`, () => {
      for (const costs of [freeFlowLinkCosts(compiled), congested(compiled, 1)]) {
        const asked = requests(compiled, { purpose });
        const plain = createRouteProvider();
        const overlay = createOverlayRouteProvider({ overlay: { targetLaneKm } });
        overlay.route(compiled, costs, asked[0]!);
        // The tables are worked out now, not after the plain search's first requests.
        expect(overlay.customize!(compiled, costs)).toBeGreaterThan(3);
        expectSameCosts(
          asked.map((r) => plain.route(compiled, costs, r)),
          asked.map((r) => overlay.route(compiled, costs, r)),
        );
      }
    });

  test('with noise, the tables give the routes the same weights search for', () => {
    const costs = congested(compiled, 1);
    const asked = requests(compiled).map((r, i) => ({ ...r, noise: 0.2, seed: 1 + (i % 7) }));
    // Before its tables a provider searches the same weights road by road: costs asked once
    // each never get tables.
    const searching = createOverlayRouteProvider({ overlay: { targetLaneKm } });
    const searched = asked.map((r) => searching.route(compiled, { ...costs }, r));
    const overlay = createOverlayRouteProvider({ overlay: { targetLaneKm } });
    overlay.route(compiled, costs, asked[0]!);
    expect(overlay.customize!(compiled, costs)).toBeGreaterThan(3);
    expectSameCosts(
      searched,
      asked.map((r) => overlay.route(compiled, costs, r)),
    );
  });

  test('customization recomputes the cells whose roads changed, and stays exact', () => {
    const costs = congested(compiled, 1);
    const asked = requests(compiled);
    const plain = createRouteProvider();
    const overlay = createOverlayRouteProvider({ overlay: { targetLaneKm } });
    overlay.route(compiled, costs, asked[0]!);
    const all = overlay.customize!(compiled, costs);
    expect(overlay.customize!(compiled, costs)).toBe(0);
    // Three roads of one cell slow down.
    const { levels, corridor } = partitionCells(compiled, { targetLaneKm });
    const cell = levels[0]!.road;
    const slowed = compiled.roads
      .filter(
        (road) =>
          !corridor[road.idx] &&
          road.access[0] === 'yes' &&
          cell[road.idx] === cell[compiled.lanes[asked[0]!.fromLane]!.road],
      )
      .slice(0, 3);
    costs.roadTravelTimeS = costs.roadTravelTimeS.slice();
    for (const road of slowed) costs.roadTravelTimeS[road.idx]! *= 4;
    costs.version++;
    const changed = overlay.customize!(compiled, costs);
    expect(changed).toBeGreaterThanOrEqual(1);
    expect(changed).toBeLessThan(all);
    expectSameCosts(
      asked.map((r) => plain.route(compiled, costs, r)),
      asked.map((r) => overlay.route(compiled, costs, r)),
    );
  });
});
