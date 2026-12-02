import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { expect, test } from 'vitest';
import { gcRow, makeHashes, sourceOf } from '../../bench/gc-gates';
import { judgeRow } from '../../bench/gc-table';
import {
  airportFrame,
  generateAirport,
  planAirport,
  type AirportIntent,
} from '../../src/citygen/airport';
import { planCity } from '../../src/citygen/land-use';
import { isStreet } from '../../src/citygen/streets';
import { writeOsm } from '../../src/citygen/xml';
import { pointInPolygon, segmentsIntersect } from '../../src/geo/polyline';
import { generatedImportOptions } from '../../src/importers/generated';
import { importOsm } from '../../src/importers/osm';
import type { City } from '../../src/schema';
import { limit } from '../timeouts';

// TASK-466 phases 2 and 3: a generated airport written as OSM tags, read back by the unchanged
// importer with the codes the generator intends; and an organic city with one (TASK-465 rules 1
// and 5, the same XML again, no street over the airside; rule 2, the same hashes in a second
// process, for the first). Rule 2 over more seeds:
// `npm run gc-gates -- <dir> --source organic+airport@7 --seeds 1-3 --repeat`.
// `bench/airport-round-trip.ts --generated` reads nine airport sizes.

/** Each element's code as the importer read it, against the generator's intent. */
function codes(city: City, intent: AirportIntent) {
  const airport = city.airport!;
  const read = (kind: string, ref: string) =>
    [
      ...new Set(
        Object.values(airport.edges)
          .filter((e) => e.kind === kind && e.ref === ref)
          .map((e) => e.maxCode),
      ),
    ].join('/');
  return {
    runway: Object.values(airport.runways).map((r) => r.maxCode),
    taxi: Object.fromEntries(intent.taxi.map((t) => [t.ref, read(t.kind, t.ref)])),
    stands: Object.fromEntries(
      Object.values(airport.stands).map((s) => [s.ref, `${s.maxCode} ${s.kind}`]),
    ),
    holds: Object.values(airport.holdingPositions)
      .map((h) => h.ref)
      .sort(),
  };
}

const intended = (intent: AirportIntent) => ({
  runway: [intent.runway.code],
  taxi: Object.fromEntries(intent.taxi.map((t) => [t.ref, t.code])),
  stands: Object.fromEntries(intent.stands.map((s) => [s.ref, `${s.code} ${s.kind}`])),
  holds: [...intent.holds].sort(),
});

test('a generated airport imports with the codes it intends', () => {
  for (const [runwayM, stands] of [
    [1200, 4],
    [2000, 7],
    [2800, 12],
  ] as const) {
    const options = { seed: 1, runwayM, stands };
    const xml = generateAirport(options);
    expect(generateAirport(options)).toBe(xml);
    const result = importOsm(xml, generatedImportOptions());
    expect(result.ok).toBe(true);
    if (!result.ok) continue;
    expect(result.diagnostics.filter((d) => d.code.startsWith('airport'))).toEqual([]);
    const { intent } = planAirport(options);
    expect(intent.stands.filter((s) => s.code === 'E' && s.kind === 'contact')).toHaveLength(
      Math.round(stands / 3),
    );
    expect(codes(result.city, intent)).toEqual(intended(intent));
    expect(Object.values(result.city.airport!.runways)[0]!.lengthM).toBeCloseTo(runwayM, 1);
    expect(Object.keys(result.city.airport!.gates)).toHaveLength(stands);
    expect(intent.stands.filter((s) => s.kind === 'remote')).toHaveLength(stands > 8 ? 2 : 1);
  }
  expect(generateAirport({ seed: 2, runwayM: 2000, stands: 7 })).not.toBe(
    generateAirport({ seed: 1, runwayM: 2000, stands: 7 }),
  );
});

test(
  'an organic city with an airport passes rules 1 and 5, no street over the airside',
  () => {
    const noBars = { cities: {}, worst: {} as never };
    for (const [seed, spec] of [
      [1, 'organic+airport@7'],
      [2, 'organic+airport2000x8@7'],
      [3, 'organic+airport1200x4@7'],
    ] as const) {
      const source = sourceOf(spec);
      const made = source.make(seed);
      const city = made.city!;
      const row = gcRow({ ...source, make: () => made }, seed, { geometry: false, morning: false });
      const [rule1, , , , rule5] = judgeRow(row, noBars, null);
      expect([rule1, rule5], spec).toEqual([
        { pass: true, why: [] },
        { pass: true, why: [] },
      ]);
      const airport = city.airport!;
      expect(airport.roadCrossings, spec).toEqual([]);
      const ring = [...airport.boundary![0]!, airport.boundary![0]![0]!];
      for (const road of Object.values(city.roads)) {
        const line = road.centerline;
        expect(
          line.some((p) => pointInPolygon(p, ring)),
          road.id,
        ).toBe(false);
        for (let k = 1; k < line.length; k++)
          for (let j = 1; j < ring.length; j++)
            expect(segmentsIntersect(line[k - 1]!, line[k]!, ring[j - 1]!, ring[j]!)).toBe(false);
      }
      const match = /airport(?:(\d+)x(\d+))?/.exec(spec)!;
      const options = {
        pattern: 'organic' as const,
        seed,
        blocks: 7,
        density: 150 as const,
        airport: { runwayM: Number(match[1] ?? 2800), stands: Number(match[2] ?? 12) },
      };
      const plan = planCity(options);
      expect(codes(city, plan.airport!.intent!), spec).toEqual(intended(plan.airport!.intent!));
      expect(writeOsm(plan), spec).toBe(made.xml);
      if (seed === 1) {
        const script = `import { makeHashes, sourceOf } from './bench/gc-gates.ts';
          console.log(JSON.stringify(makeHashes(sourceOf('${spec}'), ${seed})));`;
        const other = execFileSync(
          process.execPath,
          ['--experimental-strip-types', '--import', './bench/register.ts', '--input-type=module'],
          { input: script, encoding: 'utf8' },
        );
        expect(JSON.parse(other), spec).toEqual(makeHashes({ ...source, make: () => made }, seed));
      }
      // One access road: the only street in the southern half of the street-free strip.
      const top = plan.airport!.origin.y + airportFrame(options.airport).boundaryNorth;
      const y = new Map(plan.nodes.map((n) => [n.id, n.y]));
      const south = plan.ways.filter(
        (w) => isStreet(w) && w.nodes.some((id) => y.get(id)! < top + 100),
      );
      expect(
        south.map((w) => w.nodes.at(-1)),
        spec,
      ).toEqual([plan.airport!.access]);
    }
  },
  limit(60_000),
);

test('a city without an airport keeps its plan', () => {
  const plain = planCity({ pattern: 'organic', seed: 1, blocks: 7 });
  expect(plain.airport).toBeUndefined();
  expect(() =>
    planCity({ pattern: 'radial', seed: 1, blocks: 7, airport: { runwayM: 2000, stands: 8 } }),
  ).toThrow('organic');
  expect(() =>
    planCity({ pattern: 'organic', seed: 1, blocks: 7, airport: { runwayM: 3000, stands: 8 } }),
  ).toThrow(RangeError);
});
