import { describe, expect, test } from 'vitest';
import type { BufferGeometry, Mesh } from 'three';
import type { Vec2 } from '../geo/vec2';
import { mapPalettes } from '../render/style';
import type { ContextFeature } from '../schema';
import { buildWater, waterLevelAt } from './water';

const positions = (geometry: BufferGeometry) => {
  const p = geometry.getAttribute('position');
  return Array.from({ length: p.count }, (_, i) => ({ x: p.getX(i), y: p.getZ(i), h: p.getY(i) }));
};
const river = (sub = 'river'): ContextFeature => ({
  kind: 'area',
  class: 'water',
  sub,
  rings: [
    [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 40 },
      { x: 0, y: 40 },
      { x: 0, y: 0 },
    ],
  ],
});
const line = (cls: 'weir' | 'dam' | 'lock_gate', points: Vec2[], extra = {}): ContextFeature => ({
  kind: 'line',
  class: cls,
  line: points,
  ...extra,
});
const flowing: ContextFeature = {
  kind: 'line',
  class: 'waterway',
  sub: 'river',
  line: [
    { x: 0, y: 20 },
    { x: 200, y: 20 },
  ],
};
const part = (water: ReturnType<typeof buildWater>, name: string) =>
  water.body.getObjectByName(name) as Mesh | undefined;

describe('weirs, dams and lock gates on flat ground', () => {
  test('a weir is a crest 4 cm over the water across it, foam below it, the water one level', () => {
    const features = [
      river(),
      flowing,
      line('weir', [
        { x: 100, y: 3 },
        { x: 100, y: 37 },
      ]),
    ];
    const water = buildWater({}, features, mapPalettes.light);
    const level = waterLevelAt(water.levels, 50, 20)!;
    expect(waterLevelAt(water.levels, 150, 20)).toBe(level);
    const crest = positions(part(water, 'works concrete')!.geometry);
    expect(Math.max(...crest.map((v) => v.h))).toBeCloseTo(level + 0.04, 5);
    expect(Math.min(...crest.map((v) => v.h))).toBeCloseTo(level - 0.6, 5);
    // Lengthened into both banks, upstream of the line (the river runs east).
    const ys = crest.map((v) => v.y);
    expect(Math.min(...ys)).toBeLessThan(0);
    expect(Math.max(...ys)).toBeGreaterThan(40);
    expect(Math.max(...crest.map((v) => v.x))).toBeLessThanOrEqual(100);
    // Foam downstream, over the water, fading out.
    const foam = part(water, 'works foam')!;
    const spots = positions(foam.geometry);
    expect(spots.length).toBeGreaterThan(0);
    expect(spots.every((v) => v.x >= 100 - 1e-6 && v.x <= 104 + 1e-6)).toBe(true);
    const alpha = foam.geometry.getAttribute('color');
    expect(alpha.itemSize).toBe(4);
    expect(alpha.getW(0)).toBeGreaterThan(0);
  });

  test('pieces of one weir are joined: a pier in each gap, reaching above the bank', () => {
    const features = [
      river(),
      flowing,
      line('weir', [
        { x: 100, y: 2 },
        { x: 100, y: 12 },
      ]),
      line('weir', [
        { x: 100, y: 16 },
        { x: 100, y: 25 },
      ]),
      line('weir', [
        { x: 100, y: 38 },
        { x: 100, y: 29 },
      ]),
    ];
    const water = buildWater({}, features, mapPalettes.light);
    const works = positions(part(water, 'works concrete')!.geometry);
    expect(Math.max(...works.map((v) => v.h))).toBeCloseTo(1, 5);
    // The piers stand 2 m beyond the crest on either side along the flow.
    expect(Math.max(...works.map((v) => v.x))).toBeGreaterThan(101);
  });

  test('a lock gate stands from the bed to above the bank; a dam is a ridge, an area raised', () => {
    const gate = [
      river('lock'),
      line('lock_gate', [
        { x: 60, y: 1 },
        { x: 60, y: 39 },
      ]),
    ];
    const water = buildWater({}, gate, mapPalettes.light);
    const level = waterLevelAt(water.levels, 50, 20)!;
    const slab = positions(part(water, 'works gates')!.geometry).map((v) => v.h);
    expect(Math.max(...slab)).toBeCloseTo(0.2, 5);
    expect(Math.min(...slab)).toBeCloseTo(level - 0.6, 5);
    const dam = [
      river('reservoir'),
      line(
        'dam',
        [
          { x: 60, y: -5 },
          { x: 60, y: 45 },
        ],
        { heightM: 5 },
      ),
    ];
    const ridge = positions(
      part(buildWater({}, dam, mapPalettes.light), 'works concrete')!.geometry,
    );
    expect(Math.max(...ridge.map((v) => v.h))).toBeCloseTo(5, 5);
    const xs = ridge.map((v) => v.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(4 + 4 * 5);
  });

  test('water without works draws no works', () => {
    const water = buildWater({}, [river(), flowing], mapPalettes.light);
    expect(water.body.getObjectByName('waterworks')).toBeUndefined();
  });
});
