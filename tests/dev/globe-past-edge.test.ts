// Prototype (not for main): a wood that a tile's edge cuts has trees up to that edge
// (dev/globe/past-edge.ts).
import { describe, expect, it } from 'vitest';
import { plantedPastEdge } from '../../dev/globe/past-edge';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { compile } from '../../src/network';
import { coverAxis } from '../../src/render/land-cover';
import { placeTrees } from '../../src/render/vegetation';
import type { ContextFeature } from '../../src/schema';

type Area = Extract<ContextFeature, { kind: 'area' }>;

/** The tile's edge, metres from its middle; its own frame is the city's here. */
const half = 1000;
const area = (more: Partial<Area>, x0 = 700, x1 = half, y0 = 200, y1 = 800): Area => ({
  kind: 'area',
  class: 'green',
  sub: 'wood',
  ref: 'way/1',
  rings: [
    [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
      { x: x0, y: y0 },
    ],
  ],
  ...more,
});
const grown = (features: ContextFeature[]) => plantedPastEdge(features, (p) => p, half);
/** An outline of its own. */
const shaped = (sub: string, points: [number, number][], ref = 'way/1'): Area => ({
  ...area({ sub, ref }),
  rings: [[...points, points[0]!].map(([x, y]) => ({ x, y }))],
});

const planted = (features: ContextFeature[]) => {
  const city = { ...grid5x5(), context: { features } };
  const result = compile(city);
  if (!result.ok) throw new Error('invalid city');
  return placeTrees(result.compiled, city).trees.filter(({ pos }) => pos.x <= half);
};

describe('a wood cut by the edge of its tile', () => {
  /** Trees a square metre in a strip, metres from the edge. */
  const density = (trees: ReturnType<typeof planted>, from: number, to: number) =>
    trees.filter(({ pos }) => half - pos.x >= from && half - pos.x < to).length /
    (600 * (to - from));
  const over = (trees: ReturnType<typeof planted>) =>
    trees.filter(({ pos, crownM }) => pos.x + crownM / 2 > half).length;

  it('has as many trees at the edge as inside, and their crowns reach over it', () => {
    const trees = planted(grown([area({})]));
    const inside = density(trees, 20, 200);
    for (const strip of [0, 3, 6])
      expect(Math.abs(density(trees, strip, strip + 3) / inside - 1)).toBeLessThan(0.3);
    expect(over(trees)).toBeGreaterThan(20);
  });

  it('would end there as a wood does, with a bare strip behind a row of shrubs', () => {
    const trees = planted([area({})]);
    expect(over(trees)).toBe(0);
    expect(density(trees, 0, 1.5)).toBeLessThan(density(trees, 20, 200) * 0.3);
    expect(density(trees, 2, 4)).toBeGreaterThan(density(trees, 20, 200) * 1.5);
  });
});

describe('what grows past the edge', () => {
  it('is the side on it alone, corners included', () => {
    const [{ rings }] = grown([area({}, 700, half, 200, half)]) as [Area];
    expect(rings[0]).toEqual([
      { x: 700, y: 200 },
      { x: half, y: 200 },
      { x: 1008, y: 200 },
      { x: 1008, y: 1008 },
      { x: 700, y: 1008 },
      { x: 700, y: half },
      { x: 700, y: 200 },
    ]);
  });

  it('leaves an oblique margin where it is inside the tile', () => {
    const wood = shaped('wood', [
      [600, 100],
      [half, 400],
      [half, 700],
      [650, 350],
    ]);
    const [{ rings }] = grown([wood]) as [Area];
    expect(rings[0]).toEqual(
      [
        [600, 100],
        [half, 400],
        [1008, 400],
        [1008, 700],
        [half, 700],
        [650, 350],
        [600, 100],
      ].map(([x, y]) => ({ x, y })),
    );
    const trees = planted(grown([wood])).filter(({ source }) => source === 'wood');
    expect(trees.length).toBeGreaterThan(500);
    expect(trees.filter(({ pos }) => !pointInPolygon(pos, wood.rings[0]!))).toEqual([]);
  });

  it('is found in the frame of a quarter too', () => {
    const [scale, x0, y0] = [1.0004, 480, -510];
    const toTile = ({ x, y }: Vec2) => ({ x: x * scale + x0, y: y * scale + y0 });
    const toOwn = ({ x, y }: Vec2) => ({ x: (x - x0) / scale, y: (y - y0) / scale });
    const wood = area({}, 700, half, -half, -300);
    const own = { ...wood, rings: wood.rings.map((ring) => ring.map(toOwn)) };
    const [{ rings }] = plantedPastEdge([own], toTile, half) as [Area];
    const box = rings[0]!.map(toTile);
    expect(Math.max(...box.map(({ x }) => x))).toBeCloseTo(half + 8, 1);
    expect(Math.min(...box.map(({ y }) => y))).toBeCloseTo(-half - 8, 1);
    expect(Math.min(...box.map(({ x }) => x))).toBeCloseTo(700, 6);
  });

  it.each(['vineyard', 'orchard', 'orchard:meadow', 'plant_nursery'])(
    'is not a %s, whose rows go by its outline as those drawn on its ground do',
    (sub) => {
      for (const degrees of [20, 40, 60]) {
        const [c, s] = [Math.cos, Math.sin].map((f) => f((degrees * Math.PI) / 180)) as [
          number,
          number,
        ];
        // A field of 300 m by 120 m, turned, whose end the edge cuts off.
        const top = 100 + (half - 700) * (s / c);
        const field = shaped(sub, [
          [700, 100],
          [half, top],
          [half, top + 120 / c],
          [700 - 120 * s, 100 + 120 * c],
        ]);
        const [grew] = grown([field]) as [Area];
        expect(coverAxis(grew.rings[0]!)).toBe(coverAxis(field.rings[0]!));
        expect(grew).toBe(field);
      }
    },
  );

  it('leaves alone what does not touch the edge, and what is laid out by its outline', () => {
    const others: ContextFeature[] = [
      area({}, 100, 300),
      area({ sub: 'allotments' }),
      area({ class: 'water', sub: undefined }),
      { kind: 'point', class: 'tree', pos: { x: half, y: 0 } },
    ];
    grown(others).forEach((feature, i) => expect(feature).toBe(others[i]));
  });
});
