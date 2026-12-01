import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { importOsmCached } from '../../bench/city-cache';
import { transitTown } from '../../src/fixtures/transit-plan';
import { nearestOnPolyline, pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { compile, type CompiledCity } from '../../src/network';
import {
  busStopCounts,
  busStopPoint,
  pickBusStop,
  placeBusStops,
  unusedBusStops,
  type BusStopPlacement,
} from '../../src/render/bus-stops';
import { networkLayer, flatHeights } from '../../src/render/debug-geometry';
import { BusStops3D } from '../../src/render3d/bus-stops';
import { cityHeights } from '../../src/render3d/heights';
import type { City, OperationsPlan } from '../../src/schema';

// TASK-451: the drawing of bus stops, a pure placement both views share.

function compiled(city: City): CompiledCity {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return result.compiled;
}
function part(extract: string, bbox: [number, number, number, number]): City {
  const result = importOsmCached(readFileSync(`fixtures/osm/${extract}.osm`, 'utf8'), {
    importerVersion: 'test',
    bbox,
    terrain: false,
    busStops: true,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  return result.city;
}
/** Metres to the right of a lane, in its direction. */
function rightOf(city: CompiledCity, lane: number, p: Vec2) {
  const { point, direction } = nearestOnPolyline(city.lanes[lane]!.polyline, p);
  return (p.y - point.y) * direction.x - (p.x - point.x) * direction.y;
}
const onCarriageway = (city: CompiledCity, { road }: BusStopPlacement, p: Vec2) => {
  const { surface } = city.roads[road]!;
  return pointInPolygon(p, [...surface, surface[0]!]);
};

// York's station and its road, and Freiburg's old town by the Siegesdenkmal.
const york = part('york-walls-v11', [-1.0945, 53.9565, -1.087, 53.96]);
const freiburg = part('freiburg-altstadt', [7.838, 47.994, 7.85, 48.0]);

test('a sign stands on the kerb side, left in York', () => {
  for (const [city, side] of [
    [york, 'left'],
    [freiburg, 'right'],
  ] as const) {
    expect(city.drivingSide).toBe(side);
    const c = compiled(city);
    const placements = placeBusStops(c, city);
    expect(placements.length).toBeGreaterThan(4);
    for (const p of placements) {
      const { lane } = c.transit!.stops[p.stop]!;
      const half = c.lanes[lane]!.widthM / 2;
      for (const thing of [p.sign, ...(p.shelter ? [p.shelter] : [])]) {
        const right = rightOf(c, lane, thing);
        expect(side === 'right' ? right : -right, `stop ${p.stop}`).toBeGreaterThan(half);
        expect(onCarriageway(c, p, thing), `stop ${p.stop}`).toBe(false);
      }
    }
    expect(placements.some((p) => p.shelter)).toBe(true);
  }
});

test('a bay outline lies beside the lane', () => {
  for (const driven of ['left', 'right'] as const) {
    const { city } = transitTown(driven);
    const town = compiled(city);
    const [bay] = placeBusStops(town, city).filter((p) => p.bay);
    expect(bay).toBeDefined();
    const { lane } = town.transit!.stops[bay!.stop]!;
    const half = town.lanes[lane]!.widthM / 2;
    const away = bay!.bay!.map((p) => (driven === 'right' ? 1 : -1) * rightOf(town, lane, p));
    expect(Math.min(...away)).toBeCloseTo(half, 6);
    expect(Math.max(...away)).toBeCloseTo(half + 2.75, 6);
    // 30 m of kerb from 1.5 m ahead of the bus's front at 60 m, with 4 m of taper at each end.
    const along = bay!.bay!.map((p) => nearestOnPolyline(town.lanes[lane]!.polyline, p).along);
    expect(Math.max(...along)).toBeCloseTo(65.5, 1);
    expect(Math.min(...along)).toBeCloseTo(27.5, 1);
    expect((driven === 'right' ? 1 : -1) * rightOf(town, lane, bay!.sign)).toBeGreaterThan(
      half + 2.75,
    );
  }
});

test('3D: a post and a plate a stop, on its sign', () => {
  const { city } = transitTown('left');
  const c = compiled(city);
  const placements = placeBusStops(c, city);
  const context = new Proxy({}, { get: () => () => {}, set: () => true });
  const stops = new BusStops3D(
    placements,
    c,
    cityHeights(c, city),
    () => ({ getContext: () => context }) as unknown as HTMLCanvasElement,
  );
  expect(stops.counts).toEqual(busStopCounts(placements));
  expect(stops.signs.size).toBe(placements.length);
  expect(stops.bays.geometry.getAttribute('position').count).toBeGreaterThan(0);
  const { sign, stop } = placements[0]!;
  expect(stops.signs.get(stop)).toMatchObject({ x: sign.x, z: sign.y });
  const project = (at: { x: number; z: number }) => ({ x: at.x, y: at.z });
  expect(stops.pick(sign, project)).toEqual({ kind: 'busStop', stop });
  expect(stops.pick({ x: sign.x + 1e4, y: sign.y }, project)).toBeNull();
});

test('a stop is picked by its sign and bay; an unused one only in the debug layer', () => {
  const { city } = transitTown();
  const plan: OperationsPlan = city.transit;
  plan.stops['sp:9001'] = {
    id: 'sp:9001',
    name: 'Old Mill',
    at: { kind: 'unused', pos: { x: 300, y: 300 }, reason: 'wrong_side' },
    bay: { kind: 'lane' },
  };
  const c = compiled(city);
  const placements = placeBusStops(c, city);
  const unused = c.transit!.index.stop.get('sp:9001')!;
  expect(placements.map((p) => p.stop)).not.toContain(unused);
  const bay = placements.find((p) => p.bay)!;
  expect(pickBusStop(placements, bay.sign, 4)).toEqual({ kind: 'busStop', stop: bay.stop });
  const inBay = {
    x: (bay.bay![4]!.x + bay.bay!.at(-4)!.x) / 2,
    y: (bay.bay![4]!.y + bay.bay!.at(-4)!.y) / 2,
  };
  expect(pickBusStop(placements, inBay, 4)).toEqual({ kind: 'busStop', stop: bay.stop });
  expect(pickBusStop(placements, bay.sign, 0.5)).toBeNull();
  expect(pickBusStop(placements, { x: 300, y: 300 }, 4)).toBeNull();

  expect(unusedBusStops(c, city)).toEqual([
    { stop: unused, name: 'Old Mill', pos: { x: 300, y: 300 }, reason: 'wrong_side' },
  ]);
  expect(busStopPoint(c, city, unused)).toEqual({ x: 300, y: 300 });
  const labels = networkLayer('places', c, city, flatHeights).flatMap((item) =>
    item.target?.pick?.kind === 'busStop' ? [item.target.label] : [],
  );
  expect(labels).toEqual(['Unused bus stop Old Mill · wrong side']);
});
