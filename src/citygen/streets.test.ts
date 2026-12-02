import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseOsm } from '../importers/osm/parse';
import { planCity } from './land-use';
import {
  MAX_ARM_COS,
  MIN_EDGE_M,
  generateStreets,
  planLimits,
  planStreets,
  type StreetOptions,
} from './streets';

const organic = (seed: number, blocks = 7): StreetOptions => ({ pattern: 'organic', seed, blocks });
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

describe('TASK-461 street plans', () => {
  it('same options and seed, same bytes', () => {
    const xml = generateStreets(organic(3));
    expect(generateStreets(organic(3))).toBe(xml);
    expect(sha(generateStreets(organic(3, 16)))).toBe(sha(generateStreets(organic(3, 16))));
    // Integers of 1e-7 degrees, written with seven places: nothing depends on float printing.
    // The XML carries the streets and (TASK-462) the land use.
    expect(xml).toMatch(/<node id="1" lat="54\.\d{7}" lon="6\.\d{7}"/);
    const data = parseOsm(xml);
    if (typeof data === 'string') throw new Error(data);
    const plan = planCity(organic(3));
    expect(data.node.length).toBe(plan.nodes.length);
    expect(data.way.length).toBe(plan.ways.length);
  });

  it('another seed, another plan', () => {
    const hashes = new Set([1, 2, 3, 4, 5].map((seed) => sha(generateStreets(organic(seed)))));
    expect(hashes.size).toBe(5);
    expect(generateStreets(organic(1, 8))).not.toBe(generateStreets(organic(1, 7)));
  });

  it('no edge or angle under the minimum', () => {
    for (const blocks of [7, 16])
      for (let seed = 1; seed <= 20; seed++) {
        const { minEdgeM, maxArmCos } = planLimits(planStreets(organic(seed, blocks)));
        expect(minEdgeM, `seed ${seed}, ${blocks} blocks`).toBeGreaterThanOrEqual(MIN_EDGE_M);
        expect(maxArmCos, `seed ${seed}, ${blocks} blocks`).toBeLessThanOrEqual(MAX_ARM_COS);
      }
  });

  it('every arterial and collector leaves the bounds, local streets end at the rim', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const plan = planStreets(organic(seed, 9));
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
      for (const way of plan.ways.filter((w) => !w.stub))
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

  it('options outside the range are refused', () => {
    expect(() => planStreets(organic(1, 3))).toThrow(RangeError);
    expect(() => planStreets(organic(1.5))).toThrow(RangeError);
    expect(() => planStreets({ ...organic(1), pattern: 'radial' as 'organic' })).toThrow(
      RangeError,
    );
  });
});
