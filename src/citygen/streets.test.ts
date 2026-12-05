import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseOsm } from '../importers/osm/parse';
import { planCity } from './land-use';
import { circlePoint, RADIAL_RIVER_MIN_BLOCKS } from './radial';
import {
  MAX_ARM_COS,
  MIN_EDGE_M,
  generateStreets,
  isStreet,
  planLimits,
  planStreets,
  type Point,
  type StreetOptions,
  type StreetPlan,
} from './streets';

const organic = (seed: number, blocks = 7): StreetOptions => ({ pattern: 'organic', seed, blocks });
const radial = (seed: number, blocks = 7): StreetOptions => ({ pattern: 'radial', seed, blocks });
const withRiver = (options: StreetOptions): StreetOptions => ({ ...options, river: true });
const patterns = [organic, radial];
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

const cross = (o: Point, a: Point, b: Point) =>
  (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const segmentsCross = (a: Point, b: Point, c: Point, d: Point) =>
  cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
function insidePolygon(p: Point, ring: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      inside = !inside;
  }
  return inside;
}

/** Each street way's crossings of the water's outline, and its points in the water. */
function waterCrossings(plan: StreetPlan) {
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const water = plan.ways
    .find((w) => w.tags.some(([k, v]) => k === 'natural' && v === 'water'))!
    .nodes.map((id) => byId.get(id)!);
  return plan.ways.filter(isStreet).map((way) => {
    const points = way.nodes.map((id) => byId.get(id)!);
    let crossings = 0;
    for (let i = 0; i + 1 < points.length; i++)
      for (let k = 0; k + 1 < water.length; k++)
        if (segmentsCross(points[i]!, points[i + 1]!, water[k]!, water[k + 1]!)) crossings++;
    return {
      way,
      crossings,
      wet: points.filter((p) => insidePolygon(p, water)).length,
      endsWet: [points[0]!, points.at(-1)!].some((p) => insidePolygon(p, water)),
    };
  });
}

describe('TASK-461 street plans', () => {
  it('same options and seed, same bytes', () => {
    const xml = generateStreets(organic(3));
    expect(generateStreets(organic(3))).toBe(xml);
    expect(sha(generateStreets(organic(3, 16)))).toBe(sha(generateStreets(organic(3, 16))));
    for (const options of [radial(3), withRiver(radial(3, 16)), withRiver(organic(3))])
      expect(sha(generateStreets(options))).toBe(sha(generateStreets(options)));
    // Integers of 1e-7 degrees, written with seven places: nothing depends on float printing.
    // The XML carries the streets and (TASK-462) the land use.
    expect(xml).toMatch(/<node id="1" lat="54\.\d{7}" lon="6\.\d{7}"/);
    // The XML carries the streets and (TASK-462) the land use.
    for (const options of [organic(3), withRiver(radial(3))]) {
      const data = parseOsm(generateStreets(options));
      if (typeof data === 'string') throw new Error(data);
      const plan = planCity(options);
      expect(data.node.length).toBe(plan.nodes.length);
      expect(data.way.length).toBe(plan.ways.length);
    }
  });

  it('another seed, another plan', () => {
    for (const pattern of patterns) {
      const hashes = new Set([1, 2, 3, 4, 5].map((seed) => sha(generateStreets(pattern(seed)))));
      expect(hashes.size).toBe(5);
    }
    expect(generateStreets(organic(1, 8))).not.toBe(generateStreets(organic(1, 7)));
    expect(generateStreets(withRiver(organic(1)))).not.toBe(generateStreets(organic(1)));
  });

  it('no edge or angle under the minimum', () => {
    for (const pattern of patterns)
      for (const river of [false, true])
        for (const blocks of [7, 16])
          for (let seed = 1; seed <= 20; seed++) {
            const options = { ...pattern(seed, blocks), river };
            const { minEdgeM, maxArmCos } = planLimits(planStreets(options));
            const label = JSON.stringify(options);
            expect(minEdgeM, label).toBeGreaterThanOrEqual(MIN_EDGE_M);
            expect(maxArmCos, label).toBeLessThanOrEqual(MAX_ARM_COS);
          }
  });

  it('every arterial and collector leaves the bounds, local streets end at the rim', () => {
    for (const options of [1, 2, 3, 4, 5].flatMap((seed) => [
      organic(seed, 9),
      withRiver(organic(seed, 9)),
    ])) {
      const plan = planStreets(options);
      const byId = new Map(plan.nodes.map((node) => [node.id, node]));
      const { west, south, east, north } = plan.bounds;
      const inside = ({ x, y }: { x: number; y: number }) =>
        x > west && x < east && y > south && y < north;
      const names = (line: string) =>
        new Set(
          plan.ways
            .filter((way) => way.class === line)
            .map((way) => way.tags.find(([k]) => k === 'name')![1]),
        );
      const stubs = plan.ways.filter((way) => way.stub);
      // Two ends an arterial or collector, each run from inside the bounds to beyond them.
      expect(stubs.filter((way) => way.class === 'arterial').length).toBe(
        2 * names('arterial').size,
      );
      expect(stubs.filter((way) => way.class === 'collector').length).toBe(
        2 * names('collector').size,
      );
      expect(stubs.every((way) => way.class !== 'local')).toBe(true);
      expect(names('arterial').size).toBeGreaterThanOrEqual(4);
      for (const stub of stubs) {
        expect(inside(byId.get(stub.nodes[0]!)!)).toBe(true);
        expect(inside(byId.get(stub.nodes.at(-1)!)!)).toBe(false);
      }
      for (const way of plan.ways.filter((w) => isStreet(w) && !w.stub))
        expect(way.nodes.every((id) => inside(byId.get(id)!))).toBe(true);
    }
  });

  it('a plan has each of its parts', () => {
    const plan = planStreets(organic(1, 8));
    const tag = (key: string, value: string) =>
      plan.ways.filter((w) => w.tags.some(([k, v]) => k === key && v === value)).length;
    const nodeTag = (value: string) =>
      plan.nodes.filter((n) => n.tags.some(([, v]) => v === value)).length;
    expect(tag('junction', 'roundabout')).toBe(1);
    expect(tag('oneway', 'yes')).toBeGreaterThan(1);
    expect(tag('turn:lanes:forward', 'left|through;right')).toBeGreaterThan(0);
    expect(nodeTag('traffic_signals')).toBeGreaterThan(0);
    expect(nodeTag('stop') + nodeTag('give_way')).toBeGreaterThan(0);
    // Names: plain a to z, one a lattice line.
    for (const way of plan.ways)
      for (const [k, v] of way.tags) if (k === 'name') expect(v).toMatch(/^[A-Z][a-z]+$/);
  });

  it('a radial plan: rings round a roundabout, arterial and collector spokes leave the bounds', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const plan = planStreets(radial(seed));
      const byId = new Map(plan.nodes.map((node) => [node.id, node]));
      const { west, south, east, north } = plan.bounds;
      const stubs = plan.ways.filter((way) => way.stub);
      expect(stubs.filter((w) => w.class === 'arterial').length).toBe(4);
      expect(stubs.filter((w) => w.class === 'collector').length).toBe(4);
      for (const stub of stubs) {
        const { x, y } = byId.get(stub.nodes.at(-1)!)!;
        expect(x < west || x > east || y < south || y > north).toBe(true);
      }
      const tag = (key: string, value: string) =>
        plan.ways.filter((w) => w.tags.some(([k, v]) => k === key && v === value)).length;
      const nodeTag = (value: string) =>
        plan.nodes.filter((n) => n.tags.some(([, v]) => v === value)).length;
      expect(tag('junction', 'roundabout')).toBe(1);
      expect(tag('highway', 'secondary')).toBeGreaterThan(4);
      expect(tag('highway', 'tertiary')).toBeGreaterThan(4);
      expect(tag('turn:lanes:forward', 'left|through;right')).toBeGreaterThan(0);
      expect(nodeTag('traffic_signals')).toBeGreaterThan(0);
      expect(nodeTag('stop') + nodeTag('give_way')).toBeGreaterThan(0);
      for (const way of plan.ways)
        for (const [k, v] of way.tags) if (k === 'name') expect(v).toMatch(/^[A-Z][a-z]+$/);
    }
  });

  it('circles from the rational parametrisation: on the circle, evenly spaced', () => {
    for (let k = 0; k <= 64; k++) {
      const a = k / 16;
      const p = circlePoint(a);
      expect(Math.abs(p.x * p.x + p.y * p.y - 1)).toBeLessThan(1e-15);
      // Against trigonometry in the test only: within 0.01 degrees of a quarter turns.
      const angle = (a * Math.PI) / 2;
      expect(Math.abs(p.x - Math.cos(angle)) + Math.abs(p.y - Math.sin(angle))).toBeLessThan(4e-4);
    }
  });

  it('no street crosses the river but on a bridge', () => {
    for (const pattern of patterns)
      for (const blocks of [7, 16])
        for (let seed = 1; seed <= 20; seed++) {
          const options = withRiver(pattern(seed, blocks));
          const plan = planStreets(options);
          const label = JSON.stringify(options);
          expect(plan.ways.filter((w) => w.class === 'area').length, label).toBe(1);
          const ways = waterCrossings(plan);
          const bridges = ways.filter(({ way }) => way.bridge);
          expect(bridges.length, label).toBeGreaterThan(0);
          for (const { way, crossings, wet, endsWet } of ways) {
            if (!way.bridge) {
              expect([crossings, wet], `${label} way ${way.id}`).toEqual([0, 0]);
              continue;
            }
            // Over the water from bank to bank, both ends on land, as a layer-1 street.
            expect(crossings, `${label} bridge ${way.id}`).toBe(2);
            expect(endsWet, `${label} bridge ${way.id}`).toBe(false);
            expect(way.tags).toContainEqual(['bridge', 'yes']);
            expect(way.tags).toContainEqual(['layer', '1']);
            expect(['arterial', 'collector']).toContain(way.class);
          }
          // Every bridge meets the ground: each end is shared with a street on land.
          const used = new Map<number, number>();
          for (const way of plan.ways)
            for (const id of way.nodes) used.set(id, (used.get(id) ?? 0) + 1);
          for (const { way } of bridges) {
            expect(used.get(way.nodes[0]!), label).toBeGreaterThan(1);
            expect(used.get(way.nodes.at(-1)!), label).toBeGreaterThan(1);
          }
        }
  });

  it('the river crosses the whole map, also where an airport widens it', () => {
    for (let seed = 1; seed <= 3; seed++)
      for (const options of [
        withRiver(organic(seed, 9)),
        { ...withRiver(organic(seed, 9)), airport: { runwayM: 2800, stands: 12 } },
        { ...withRiver(organic(seed, 7)), airport: { runwayM: 1200, stands: 4 } },
      ]) {
        const { river, bounds } = planStreets(options);
        const xs = river!.map((p) => p.x);
        expect(Math.min(...xs), JSON.stringify(options)).toBeLessThan(bounds.west - 200);
        expect(Math.max(...xs), JSON.stringify(options)).toBeGreaterThan(bounds.east + 200);
      }
  });

  it('options outside the range are refused', () => {
    expect(() => planStreets(organic(1, 3))).toThrow(RangeError);
    expect(() => planStreets(organic(1.5))).toThrow(RangeError);
    expect(() => planStreets({ ...organic(1), pattern: 'grid' as 'organic' })).toThrow(RangeError);
    // A radial plan names each ring and spoke with a word of its own: 60 words at most.
    expect(() => planStreets(radial(1, 21))).not.toThrow();
    expect(() => planStreets(radial(1, 22))).toThrow(RangeError);
  });

  it('a radial plan with a river starts at its minimum size, and every seed there plans', () => {
    // Below it two rings leave the river no room: 32 of 40 seeds found no plan at 4 and 5 blocks.
    expect(() => planStreets(withRiver(radial(1, RADIAL_RIVER_MIN_BLOCKS - 1)))).toThrow(
      /radial plan with a river needs at least 6 blocks/,
    );
    expect(() => planStreets(radial(1, RADIAL_RIVER_MIN_BLOCKS - 1))).not.toThrow();
    for (let seed = 1; seed <= 40; seed++)
      expect(planStreets(withRiver(radial(seed, RADIAL_RIVER_MIN_BLOCKS))).river).not.toBeNull();
  });
});
