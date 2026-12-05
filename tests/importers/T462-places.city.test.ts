import { expect, test } from 'vitest';
import { placesReading, readGenerated } from '../../bench/gc-probe';
import { planCity, type CityOptions } from '../../src/citygen/land-use';
import { pointInPolygon, segmentsIntersect } from '../../src/geo/polyline';
import { limit } from '../timeouts';

// TASK-462: the land use of generated cities through the unchanged importer. The importer's own
// sums of residents and jobs against the target, one place a block and use on the faces the
// generator meant, a car exit and a walk route for every place, and outlines clear of every road.

const organic = (seed: number, blocks = 7, density?: CityOptions['density']): CityOptions => ({
  pattern: 'organic',
  seed,
  blocks,
  ...(density && { density }),
});

test(
  'T462 residents and jobs within 5% of the target',
  () => {
    for (const options of [organic(1, 7, 80), organic(1, 7), organic(1, 7, 250), organic(2, 16)]) {
      const { city, compiled } = readGenerated(options);
      const read = placesReading(city, compiled, options);
      const label = JSON.stringify(options);
      expect(Math.abs(read.residentsError), label).toBeLessThan(0.05);
      expect(Math.abs(read.jobsError), label).toBeLessThan(0.05);
      expect(Math.abs(read.jobsPerResident / 0.5 - 1), label).toBeLessThan(0.05);
    }
  },
  limit(240_000),
);

test(
  'T462 20 seeds: outlines clear of roads, one place a block and use, an entrance and a walk route each',
  () => {
    for (let seed = 1; seed <= 20; seed++) {
      const options = organic(seed);
      const { city, compiled, diagnostics } = readGenerated(options);
      const read = placesReading(city, compiled, options);
      const at = `seed ${seed}`;
      expect(
        Object.keys(diagnostics).filter((d) => d.startsWith('error')),
        at,
      ).toEqual([]);
      expect(read.clearance.over, at).toEqual({ lane: 0, sidewalk: 0, junction: 0, water: 0 });
      expect(read.clearance.overlaps, at).toBe(0);
      // Every place has a car exit; at most 1% lack a walk route where the walk graph reaches.
      expect(read.withoutCarExit, at).toBe(0);
      expect(read.withoutWalkRoute / read.places, at).toBeLessThanOrEqual(0.01);
      // The importer's blocks (`streetBlocks`) are the generator's faces: each block's outlines
      // make one place, of its use, shaped as the face (area within 3%), and no other.
      const plan = planCity(options);
      const places = Object.values(city.places);
      const byWay = new Map(
        places.flatMap((p) => (p.provenance.osmIds ?? []).map((id) => [id, p] as const)),
      );
      const kind = {
        residential: 'residential',
        office: 'work',
        retail: 'retail',
        industrial: 'work',
      };
      for (const block of plan.blocks) {
        if (block.zone === 'park' || block.zone === 'school') {
          expect(
            block.outlines.every((o) => !byWay.has(o.way)),
            at,
          ).toBe(true);
          continue;
        }
        const owners = new Set(block.outlines.map((o) => byWay.get(o.way)));
        expect(owners.size, `${at} ${block.zone}`).toBe(1);
        const place = [...owners][0]!;
        expect(place.kind).toBe(kind[block.zone]);
        expect(place.provenance.osmIds).toEqual(block.outlines.map((o) => o.way));
        expect(place.shape.kind).toBe('polygon');
        if (place.shape.kind !== 'polygon') continue;
        const ring = place.shape.ring;
        let twice = 0;
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i]!,
            b = ring[(i + 1) % ring.length]!;
          twice += a.x * b.y - b.x * a.y;
        }
        expect(Math.abs(Math.abs(twice / 2) / block.face.area - 1), at).toBeLessThan(0.03);
      }
    }
  },
  limit(600_000),
);

test(
  'T462 with a river and on the radial plan: outlines clear of roads and water, no place in water',
  () => {
    for (const options of <CityOptions[]>[
      { ...organic(1), river: true },
      { pattern: 'radial', seed: 1, blocks: 7 },
      { pattern: 'radial', seed: 2, blocks: 7, river: true },
    ]) {
      const at = JSON.stringify(options);
      const { city, compiled, diagnostics } = readGenerated(options);
      const read = placesReading(city, compiled, options);
      expect(
        Object.keys(diagnostics).filter((d) => d.startsWith('error')),
        at,
      ).toEqual([]);
      expect(Math.abs(read.residentsError), at).toBeLessThan(0.05);
      expect(read.clearance.over, at).toEqual({ lane: 0, sidewalk: 0, junction: 0, water: 0 });
      expect(read.clearance.overlaps, at).toBe(0);
      expect(read.withoutCarExit, at).toBe(0);
      // The water the clearance measures against is there, and no place's outline touches it.
      const water = (city.context?.features ?? []).flatMap((f) =>
        f.kind === 'area' && f.class === 'water' ? f.rings : [],
      );
      expect(water.length > 0, at).toBe(!!options.river);
      for (const place of Object.values(city.places)) {
        if (place.shape.kind !== 'polygon') continue;
        const ring = place.shape.ring;
        for (const w of water) {
          expect(
            ring.some((p) => pointInPolygon(p, w)),
            `${at} ${place.id}`,
          ).toBe(false);
          expect(
            ring.some((p, i) =>
              w.some(
                (q, j) => j > 0 && segmentsIntersect(p, ring[(i + 1) % ring.length]!, w[j - 1]!, q),
              ),
            ),
            `${at} ${place.id}`,
          ).toBe(false);
        }
      }
    }
  },
  limit(120_000),
);

test(
  'T462 a park or a school makes no trip',
  () => {
    const options = organic(3, 9);
    const { city } = readGenerated(options);
    const plan = planCity(options);
    const parks = plan.blocks.filter((b) => b.zone === 'park' && b.area !== null);
    const schools = plan.blocks.filter((b) => b.zone === 'school' && b.area !== null);
    expect(parks.length).toBeGreaterThan(0);
    expect(schools.length).toBeGreaterThan(0);
    const places = Object.values(city.places);
    for (const park of parks)
      expect(places.filter((p) => p.provenance.osmIds?.includes(park.area!))).toEqual([]);
    for (const school of schools) {
      const place = places.find((p) => p.provenance.osmIds?.includes(school.area!))!;
      expect(place.kind).toBe('school');
      expect([place.population, place.jobs]).toEqual([0, 0]);
    }
    expect(
      city.context!.features.filter((f) => f.kind === 'area' && f.class === 'green').length,
    ).toBe(parks.length);
  },
  limit(120_000),
);
