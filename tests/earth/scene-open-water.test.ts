import { describe, expect, it } from 'vitest';
import { mapPalettes } from '../../src/render/style';
import { banksWithin, buildWater } from '../../src/render3d/water';
import { overTheEdge } from '../../src/earth/scene/open-water';
import type { ContextFeature } from '../../src/schema/city';

const box = { min: { x: -100, y: -100 }, max: { x: 100, y: 100 } };
const at = (...points: [number, number][]) => points.map(([x, y]) => ({ x, y }));
const area = (kind: 'water' | 'green', ring: { x: number; y: number }[]) =>
  ({ kind: 'area', class: kind, rings: [ring] }) as unknown as ContextFeature;
const over = (feature: ContextFeature) => overTheEdge([feature], box, 60)[0]!;

describe('water at the edge of a piece', () => {
  it('goes on over the edge, its shore inside as it was', () => {
    const sea = area('water', at([-100, 0], [0, 10], [100, 5], [100, 100], [-100, 100], [-100, 0]));
    expect(over(sea)).toMatchObject({
      rings: [
        at([-160, 0], [-100, 0], [0, 10], [100, 5], [160, 5], [160, 160], [-160, 160], [-160, 0]),
      ],
    });
  });
  it('keeps a pond, a pond that touches the edge, and what is no water', () => {
    for (const feature of [
      area('water', at([0, 0], [10, 0], [10, 10], [0, 0])),
      area('water', at([90, 0], [100, 5], [90, 10], [90, 0])),
      area('green', at([-100, 0], [0, 0], [-100, 50], [-100, 0])),
    ])
      expect(over(feature)).toEqual(feature);
  });
  it('has no bank beyond the edge, and one along the shore', () => {
    const sea = area('water', at([-100, 0], [100, 0], [100, 100], [-100, 100], [-100, 0]));
    const water = buildWater({}, [over(sea)], mapPalettes.light);
    banksWithin(water, box);
    const at3 = water.body.geometry.getAttribute('position');
    const banks = Array.from({ length: water.wallVertices }, (_, i) => at3.getZ(i));
    expect(Math.max(...banks)).toBeLessThan(20);
    expect(banks.filter(Boolean).length).toBeGreaterThan(0);
    water.surface.geometry.computeBoundingBox();
    expect(water.surface.geometry.boundingBox!.max.z).toBeCloseTo(160, 0);
  });
  it('lets a brook go on from its end', () => {
    const brook = {
      kind: 'line',
      class: 'waterway',
      line: at([0, 0], [100, 40]),
    } as unknown as ContextFeature;
    expect(over(brook)).toMatchObject({ line: at([0, 0], [100, 40], [160, 40]) });
  });
});
