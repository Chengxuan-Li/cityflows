import { expect, test } from 'vitest';
import {
  PATTERNS,
  SMALL_BLOCKS,
  gcRow,
  measureReach,
  planStops,
  sourceOf,
  type GcRow,
  type GcSource,
} from '../../bench/gc-gates';
import { judgeRow } from '../../bench/gc-table';
import { planCity } from '../../src/citygen/land-use';
import { compile } from '../../src/network';
import type { City } from '../../src/schema';
import { limit } from '../timeouts';

// TASK-465 phase 2: one city a pattern, about 240 roads (7 blocks, seed 1, density 150), as the app
// generates it: rules 1 (import) and 5 (reach). The 20-seed and 1,000-road runs are
// `npm run gc-gates` (findings 2026-12-02-generated-cities). About 5 s a pattern.

const noBars = { cities: {}, worst: {} as never };
const rows = new Map<string, GcRow>();
const row = (pattern: string) => {
  if (!rows.has(pattern))
    rows.set(
      pattern,
      gcRow(sourceOf(`${pattern}@${SMALL_BLOCKS}`), 1, { geometry: false, morning: false }),
    );
  return rows.get(pattern)!;
};

test(
  'one city a pattern imports without errors',
  () => {
    for (const pattern of PATTERNS) {
      const r = row(pattern);
      const [rule1, , , , rule5] = judgeRow(r, noBars);
      expect(rule1, pattern).toEqual({ pass: true, why: [] });
      expect(rule5, pattern).toEqual({ pass: true, why: [] });
      expect(r.import.roads, pattern).toBeGreaterThan(200);
      expect(r.import.roads, pattern).toBeLessThan(280);
      expect(r.reach!.stops, pattern).toBeGreaterThan(0);
    }
  },
  limit(120_000),
);

const cities = new Map<string, ReturnType<GcSource['make']>>();
const madeCity = (pattern: string) => {
  if (!cities.has(pattern)) cities.set(pattern, sourceOf(`${pattern}@${SMALL_BLOCKS}`).make(1));
  return cities.get(pattern)!;
};

test(
  "the plan's counts come back",
  () => {
    for (const pattern of PATTERNS) {
      const options = { pattern, seed: 1, blocks: SMALL_BLOCKS } as Parameters<typeof planCity>[0];
      const plan = planCity(options);
      const made = madeCity(pattern);
      const city: City = made.city!;
      const result = compile(city);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
      const tagged = (value: string) =>
        plan.nodes.filter((n) => n.tags.some(([k, v]) => k === 'highway' && v === value)).length;
      const nodes = Object.values(city.nodes);
      expect(nodes.filter((n) => n.control === 'signal').length, pattern).toBe(
        tagged('traffic_signals'),
      );
      // A gateway where each street run past the plan leaves the bounds.
      const places = Object.values(city.places);
      expect(places.filter((p) => p.kind === 'gateway').length, pattern).toBe(
        plan.ways.filter((w) => w.stub).length,
      );
      // One place a block of its use (parks none), and one a shop's surface lot.
      const kinds = (list: string[]) =>
        list.reduce<Record<string, number>>((n, k) => ({ ...n, [k]: (n[k] ?? 0) + 1 }), {});
      const use = { office: 'work', industrial: 'work' } as Record<string, string>;
      const planned = plan.blocks.flatMap((b) =>
        b.zone === 'park' ? [] : [use[b.zone] ?? b.zone, ...(b.lot ? ['parking'] : [])],
      );
      expect(kinds(places.filter((p) => p.kind !== 'gateway').map((p) => p.kind)), pattern).toEqual(
        kinds(planned),
      );
      // Every bus stop pole, read by the importer's reader with the plan's stops on.
      const stops = Object.values(planStops(city, result.compiled, made.xml!).transit!.stops);
      expect(stops.length, pattern).toBe(plan.busStops.flatMap((pair) => pair.poles).length);
    }
  },
  limit(120_000),
);

// Review 2026-12-02: `carService` serves a place through public kerb parking nearby, so a city whose
// places lost their connectors still passed rule 5. Their own connectors and the compiler's
// `place_no_connector` and `place_no_exit` now count.
test(
  'places without connectors fail rule 5',
  () => {
    const city = structuredClone(madeCity('organic').city!);
    const stripped = Object.values(city.places).filter((p) => p.kind !== 'gateway');
    for (const place of stripped) place.connectors = [];
    const result = compile(city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
    const reach = measureReach(city, result.compiled, null, result.diagnostics);
    expect(reach.unreachableByCar.length).toBe(stripped.length);
    expect(reach.placesNoConnector.length).toBe(stripped.length);
    const rule5 = judgeRow(
      { ...row('organic'), reach: { ...reach, busPlan: true } },
      noBars,
    )[4] as {
      pass: boolean;
      why: string[];
    };
    expect(rule5.pass).toBe(false);
    expect(rule5.why).toContain(`${stripped.length} places not by car`);
    expect(rule5.why).toContain(`${stripped.length} places without connectors`);
  },
  limit(120_000),
);
