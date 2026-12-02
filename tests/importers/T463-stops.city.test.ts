import { expect, test } from 'vitest';
import { generateStreets, planStreets, type StreetOptions } from '../../src/citygen/streets';
import { generatedImportOptions } from '../../src/importers/generated';
import { importOsm } from '../../src/importers/osm';
import { readBusStops } from '../../src/importers/osm/bus-stops';
import { parseOsm } from '../../src/importers/osm/parse';
import { compile } from '../../src/network';
import type { DrivingSide } from '../../src/schema';
import { limit } from '../timeouts';

// TASK-463 phase 1: the generator's bus stop poles through the unchanged importer, with its bus
// stop reader on, driving on either side (a plan in Germany, one in the United Kingdom, whose
// XML says so). About 1 s an import.

const organic = (seed: number, blocks = 7): StreetOptions => ({ pattern: 'organic', seed, blocks });
const sides: DrivingSide[] = ['right', 'left'];
/** The plan on that side of the road: in Germany or in the United Kingdom. */
const on = (options: StreetOptions, side: DrivingSide): StreetOptions =>
  side === 'left' ? { ...options, country: 'gb' } : options;

const cache = new Map<string, ReturnType<typeof imported>>();
function imported(options: StreetOptions) {
  const xml = generateStreets(options);
  const result = importOsm(xml, { ...generatedImportOptions(), busStops: true });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  const compiled = compile(result.city);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics.slice(0, 3)));
  const data = parseOsm(xml);
  if (typeof data === 'string') throw new Error(data);
  return {
    city: result.city,
    compiled: compiled.compiled,
    reading: readBusStops(data, result.city, compiled.compiled),
  };
}
const cached = (options: StreetOptions) => {
  const key = JSON.stringify(options);
  if (!cache.has(key)) cache.set(key, imported(options));
  return cache.get(key)!;
};

test(
  'T463 every generated stop is read, left- and right-hand, 10 seeds',
  () => {
    for (const side of sides)
      for (let seed = 1; seed <= 10; seed++) {
        const at = `seed ${seed}, ${side}-hand`;
        const options = on(organic(seed), side);
        const plan = planStreets(options);
        const { city, compiled } = cached(options);
        expect(city.drivingSide, at).toBe(side);
        const stops = Object.values(city.transit!.stops);
        const poles = plan.busStops.flatMap((pair) => pair.poles);
        expect(stops.length, at).toBe(poles.length);
        expect(stops.map((s) => s.osmIds).sort(), at).toEqual(poles.map((id) => [id]).sort());
        for (const pair of plan.busStops) {
          const [a, b] = pair.poles.map((id) => stops.find((s) => s.osmIds?.[0] === id)!);
          for (const stop of [a!, b!]) {
            expect(stop.name, at).toBe(pair.name);
            if (stop.at.kind !== 'road') throw new Error(`${at}: ${JSON.stringify(stop.at)}`);
            // On the link the pair stands beside, with room before and after the bus.
            const road = city.roads[stop.at.roadId]!;
            expect(road.provenance.osmIds, at).toContain(pair.way);
            const length = compiled.roads.find((r) => r.id === road.id)!.lengthM;
            expect(stop.at.positionM, at).toBeGreaterThan(30);
            expect(length - stop.at.positionM, at).toBeGreaterThan(30);
          }
          // The two poles serve the two directions.
          if (a!.at.kind === 'road' && b!.at.kind === 'road') {
            const [ra, rb] = [city.roads[a!.at.roadId]!, city.roads[b!.at.roadId]!];
            expect([ra.from, ra.to], at).toEqual([rb.to, rb.from]);
          }
        }
      }
  },
  limit(240_000),
);

test(
  'T463 none unused: one stop place a pair, facing stops, none in a junction group',
  () => {
    const cases = [
      ...sides.flatMap((side) => [1, 2, 3].map((seed) => [organic(seed), side] as const)),
      [organic(1, 16), 'right'] as const,
      [organic(1, 16), 'left'] as const,
    ];
    for (const [options, side] of cases) {
      const at = `seed ${options.seed}, ${options.blocks} blocks, ${side}-hand`;
      const plan = planStreets(on(options, side));
      const { city, reading } = cached(on(options, side));
      expect(reading.unused, at).toEqual([]);
      expect(
        Object.values(city.transit!.stops).filter((s) => s.at.kind === 'unused'),
        at,
      ).toEqual([]);
      expect(reading.stops.length, at).toBe(2 * plan.busStops.length);
      expect(reading.places.length, at).toBe(plan.busStops.length);
      for (const place of reading.places) {
        expect(place.stops.length, at).toBe(2);
        const [s, t] = place.stops.map((i) => reading.stops[i]!);
        expect(s!.opposite, at).toBe(t!.id);
        expect(s!.inferred, at).toEqual([]);
      }
      expect(city.junctionGroups ?? {}, at).toEqual({});
    }
  },
  limit(240_000),
);

test(
  'T463 with a river and on the radial plan: every stop read, none on a bridge',
  () => {
    for (const options of <StreetOptions[]>[
      { ...organic(1), river: true },
      { pattern: 'radial', seed: 1, blocks: 7 },
      { pattern: 'radial', seed: 2, blocks: 7, river: true },
    ]) {
      const at = JSON.stringify(options);
      const plan = planStreets(options);
      const { city, reading } = cached(options);
      const poles = plan.busStops.flatMap((pair) => pair.poles);
      expect(poles.length, at).toBeGreaterThan(0);
      const stops = Object.values(city.transit!.stops);
      expect(stops.map((s) => s.osmIds).sort(), at).toEqual(poles.map((id) => [id]).sort());
      expect(reading.unused, at).toEqual([]);
      const bridges = new Set(plan.ways.filter((w) => w.bridge).map((w) => w.id));
      if (options.river) expect(bridges.size, at).toBeGreaterThan(0);
      for (const stop of stops) {
        if (stop.at.kind !== 'road') throw new Error(`${at}: ${JSON.stringify(stop.at)}`);
        const road = city.roads[stop.at.roadId]!;
        expect(
          road.provenance.osmIds!.filter((id) => bridges.has(id)),
          at,
        ).toEqual([]);
      }
    }
  },
  limit(60_000),
);
