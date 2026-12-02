import { describe, expect, it } from 'vitest';
import { parseOsm } from '../importers/osm/parse';
import {
  blockFaces,
  CLEARANCE_M,
  inside,
  ringDistance,
  segmentDistance,
  signedArea,
} from './buildings';
import {
  DENSITIES,
  JOBS_PER_RESIDENT,
  M2_PER_PERSON,
  MAX_LEVELS,
  planCity,
  type CityOptions,
} from './land-use';
import { generateStreets, isStreet, planStreets } from './streets';

const organic = (seed: number, blocks = 7, density?: CityOptions['density']): CityOptions => ({
  pattern: 'organic',
  seed,
  blocks,
  ...(density && { density }),
});

describe('TASK-462 land use', () => {
  it('same seed, same outlines', () => {
    const a = planCity(organic(3));
    expect(planCity(organic(3)).blocks).toEqual(a.blocks);
    expect(generateStreets(organic(3))).toBe(generateStreets(organic(3)));
    expect(planCity(organic(4)).blocks).not.toEqual(a.blocks);
    // The streets are the street plan's, but for the nodes the lots' service roads leave from.
    const streets = planStreets(organic(3));
    const ways = a.ways.filter(isStreet);
    expect(ways.map((w) => w.id)).toEqual(streets.ways.map((w) => w.id));
    for (const [k, way] of ways.entries())
      expect(way.nodes.filter((id) => streets.ways[k]!.nodes.includes(id))).toEqual(
        streets.ways[k]!.nodes,
      );
  });

  it('no outline crosses a road, another outline or a bus stop', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const plan = planCity(organic(seed));
      const byId = new Map(plan.nodes.map((n) => [n.id, n]));
      const segments = plan.ways
        .filter(isStreet)
        .flatMap((way) =>
          way.nodes
            .slice(1)
            .map(
              (id, k) =>
                [byId.get(way.nodes[k]!)!, byId.get(id)!, CLEARANCE_M[way.class]!] as const,
            ),
        );
      // Least margin over every outline and lot: to each street (less its clearance), to the
      // other outlines of its block (blocks do not overlap); 30 m boxes skip far streets.
      // TASK-463's bus stop poles, free nodes beside the arterials.
      const poles = plan.busStops.flatMap((pair) => pair.poles.map((id) => byId.get(id)!));
      expect(poles.length).toBeGreaterThan(0);
      let road = Infinity,
        stop = Infinity,
        gap = Infinity,
        outside = 0;
      for (const block of plan.blocks) {
        const rings = [
          ...block.outlines.map((o) => o.ring),
          ...(block.lot ? [block.lot.ring] : []),
        ];
        for (const [i, ring] of rings.entries()) {
          if (!ring.every((p) => inside(p, block.face.ring))) outside++;
          const x = ring.map((p) => p.x),
            y = ring.map((p) => p.y);
          const [minX, maxX, minY, maxY] = [
            Math.min(...x) - 30,
            Math.max(...x) + 30,
            Math.min(...y) - 30,
            Math.max(...y) + 30,
          ];
          for (const [a, b, clearance] of segments) {
            if (Math.max(a.x, b.x) < minX || Math.min(a.x, b.x) > maxX) continue;
            if (Math.max(a.y, b.y) < minY || Math.min(a.y, b.y) > maxY) continue;
            for (let k = 0; k < ring.length; k++)
              road = Math.min(
                road,
                segmentDistance(ring[k]!, ring[(k + 1) % ring.length]!, a, b) - clearance,
              );
          }
          for (const p of poles)
            for (let k = 0; k < ring.length; k++)
              stop = Math.min(stop, segmentDistance(ring[k]!, ring[(k + 1) % ring.length]!, p, p));
          for (const other of rings.slice(i + 1)) gap = Math.min(gap, ringDistance(ring, other));
        }
      }
      expect({ seed, outside, road: road >= 0, stop: stop >= 3, gap: gap >= 1.5 }).toEqual({
        seed,
        outside: 0,
        road: true,
        stop: true,
        gap: true,
      });
    }
  });

  it('zones cover every block once', () => {
    for (const seed of [1, 2, 3]) {
      const plan = planCity(organic(seed, 9));
      const { faces } = blockFaces(planStreets(organic(seed, 9)));
      expect(plan.blocks.map((b) => b.face.centre)).toEqual(faces.map((f) => f.centre));
      const zones = new Map<string, number>();
      for (const b of plan.blocks) zones.set(b.zone, (zones.get(b.zone) ?? 0) + 1);
      for (const zone of ['residential', 'office', 'retail', 'industrial', 'school', 'park'])
        expect(zones.get(zone), `seed ${seed} ${zone}`).toBeGreaterThan(0);
      // Every block but a park holds outlines; every shop block one lot.
      for (const b of plan.blocks) {
        expect(b.outlines.length > 0, `seed ${seed} ${b.zone}`).toBe(b.zone !== 'park');
        expect(b.lot !== null).toBe(b.zone === 'retail');
      }
      // The blocks and the streets around them fill the area inside the rim.
      const blocks = plan.blocks.reduce((sum, b) => sum + b.face.area, 0);
      expect(blocks / (plan.target.areaHa * 10_000)).toBeGreaterThan(0.95);
    }
  });

  it('levels are written, positive, at most 25', () => {
    for (const density of DENSITIES) {
      const xml = generateStreets(organic(5, 7, density));
      const data = parseOsm(xml);
      if (typeof data === 'string') throw new Error(data);
      const buildings = data.way.filter((w) => w.tag.building);
      expect(buildings.length).toBeGreaterThan(300);
      for (const way of buildings) {
        const levels = Number(way.tag['building:levels']);
        expect(Number.isInteger(levels) && levels >= 1 && levels <= MAX_LEVELS).toBe(true);
        expect(way.tag['roof:shape']).toBe('flat');
        if (way.tag.building === 'retail' || way.tag.building === 'industrial')
          expect(levels).toBe(1);
      }
    }
  });

  it('the levels give the residents and jobs asked for', () => {
    for (const density of DENSITIES) {
      const plan = planCity(organic(6, 7, density));
      const floor = (zone: string) =>
        plan.blocks
          .filter((b) => b.zone === zone)
          .flatMap((b) => b.outlines)
          .reduce((sum, o) => sum + signedArea(o.ring) * o.levels, 0);
      const residents = floor('residential') / M2_PER_PERSON.residential;
      const jobs =
        floor('office') / M2_PER_PERSON.office +
        floor('retail') / M2_PER_PERSON.retail +
        floor('industrial') / M2_PER_PERSON.industrial;
      expect(plan.target.residents).toBeCloseTo(density * plan.target.areaHa, 6);
      expect(Math.abs(residents / plan.target.residents - 1)).toBeLessThan(0.01);
      expect(Math.abs(jobs / (JOBS_PER_RESIDENT * plan.target.residents) - 1)).toBeLessThan(0.01);
    }
  });

  it('options outside the range are refused', () => {
    expect(() => planCity({ ...organic(1), density: 100 as 80 })).toThrow(RangeError);
  });
});
