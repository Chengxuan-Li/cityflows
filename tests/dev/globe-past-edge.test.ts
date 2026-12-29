// Prototype (not for main): a wood that a tile's edge cuts has trees up to that edge
// (dev/globe/past-edge.ts).
import { describe, expect, it } from 'vitest';
import { plantedPastEdge, treesToEdge } from '../../dev/globe/past-edge';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { compile } from '../../src/network';
import { coverAxis } from '../../src/render/land-cover';
import { placeTreesParts, treeCap } from '../../src/render/vegetation';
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
/** As the near detail plants them (detail.ts), or as the app alone does; those in the tile. */
const inTile = ({ x, y }: Vec2) => Math.max(Math.abs(x), Math.abs(y)) <= half;
const plant = (features: ContextFeature[], toEdge = true, own = inTile) => {
  const city = { ...grid5x5(), context: { features } };
  const result = compile(city);
  if (!result.ok) throw new Error('invalid city');
  const same = (p: Vec2) => p;
  const parts = toEdge
    ? treesToEdge(result.compiled, city, same, same, half, own)
    : placeTreesParts(result.compiled, city);
  for (;;) {
    const { done, value } = parts.next();
    if (done) return value.trees.filter(({ pos }) => inTile(pos));
  }
};

describe('a wood cut by the edge of its tile', () => {
  type Trees = ReturnType<typeof plant>;
  /** Trees a square metre in a strip, metres from the edge. */
  const density = (trees: Trees, from: number, to: number) =>
    trees.filter(({ pos }) => half - pos.x >= from && half - pos.x < to).length /
    (600 * (to - from));
  const over = (trees: Trees) =>
    trees.filter(({ pos, crownM }) => pos.x + crownM / 2 > half).length;

  it('has as many trees at the edge as inside, and their crowns reach over it', () => {
    const trees = plant([area({})]);
    const inside = density(trees, 20, 200);
    for (const strip of [0, 3, 6])
      expect(Math.abs(density(trees, strip, strip + 3) / inside - 1)).toBeLessThan(0.3);
    expect(over(trees)).toBeGreaterThan(20);
  });

  it('would end there as a wood does, with a bare strip behind a row of shrubs', () => {
    const trees = plant([area({})], false);
    expect(over(trees)).toBe(0);
    expect(density(trees, 0, 1.5)).toBeLessThan(density(trees, 20, 200) * 0.3);
    expect(density(trees, 2, 4)).toBeGreaterThan(density(trees, 20, 200) * 1.5);
  });

  it('leaves no other wood short where the app stops at its most trees', () => {
    // The one planted first ends at the edge; the other gets what is left of the most.
    const woods = [area({}, -half, half, 0, half), area({ ref: 'way/2' }, -900, 900, -half, -10)];
    const app = plant(woods, false),
      ours = plant(woods);
    expect(app).toHaveLength(treeCap);
    expect(ours).toHaveLength(treeCap);
    const other = (trees: Trees) => trees.filter(({ pos }) => pos.y < -10).length;
    expect(other(app)).toBeGreaterThan(5000);
    // A little more: the app counts the shrubs along the tile's edge too.
    expect(other(ours) / other(app)).toBeGreaterThan(1);
    expect(other(ours) / other(app)).toBeLessThan(1.1);
    // Where one is drawn on past the edge, the trees there stand no closer for it, nor farther.
    const strip = (from: number, to: number) =>
      ours.filter(({ pos }) => {
        const away = half - Math.abs(pos.x);
        return pos.y > 100 && pos.y < 900 && away >= from && away < to;
      }).length /
      (to - from);
    for (const from of [0, 2, 4, 6])
      expect(Math.abs(strip(from, from + 2) / strip(20, 200) - 1)).toBeLessThan(0.3);
    expect(ours).toEqual(plant(woods));
  }, 60_000);
});

it('asks the tile which trees are its own where the app stops at its most', () => {
  // Those that are not are given to the second planting as mapped trees. By a rule of its own, a tree
  // on the very edge could count here and be left out there.
  const own = (p: Vec2) => inTile(p) && p.x < half - 20;
  const trees = plant([area({}, -half, half, 0, half), area({}, -900, 900, -half, -10)], true, own);
  const mapped = trees.filter(({ source }) => source === 'osm');
  expect(mapped.length).toBeGreaterThan(20);
  expect(mapped.filter(({ pos }) => own(pos))).toEqual([]);
}, 60_000);

describe('what a tile knows of its neighbours’ ground', () => {
  /** The tile's trees that are not mapped: those the app counts. */
  const counted = (trees: ReturnType<typeof plant>) =>
    trees.filter(({ source }) => source !== 'osm').length;
  const row = (ref: string, line: Vec2[]): ContextFeature => ({
    ...{ kind: 'line', class: 'tree_row', ref },
    line,
    spacingM: 3,
  });

  it('takes no tree from it where the app stops at its most trees', () => {
    // The app plants from the middle out: the wood in the corner is the last, after those past the edge.
    const corner = area({ ref: 'way/3' }, 900, half, -half, -900);
    const woods = [area({}, -half, half, 0, half), area({ ref: 'way/2' }, -900, 900, -190, -10)];
    // Avenues that lie past the edge or lead over it, and small woods there.
    const past = 1120;
    const beside: ContextFeature[] = [
      ...[1, 2, 3].map((i) =>
        row(`way/${10 + i}`, [
          { x: half + 25 * i, y: -past },
          { x: half + 25 * i, y: past },
        ]),
      ),
      row('way/20', [
        { x: 700, y: -5 },
        { x: past, y: -5 },
      ]),
      ...[-900, -200, 400].map((y, i) =>
        area({ ref: `way/${30 + i}` }, half + 55, past, y, y + 600),
      ),
    ];
    const alone = plant([...woods, corner]),
      trees = plant([...woods, corner, ...beside]);
    expect(counted(alone)).toBeGreaterThan(treeCap * 0.95);
    // The avenue over the edge has 101 trees in the tile, some in the place of others.
    expect(Math.abs(counted(trees) - counted(alone))).toBeLessThan(150);
    const last = (of: typeof trees) => of.filter(({ pos }) => pos.x > 900 && pos.y < -900).length;
    expect(last(alone)).toBeGreaterThan(200);
    expect(last(trees)).toBe(last(alone));
    // Those of the avenue over the edge stand where the other tile has them, up to the edge.
    const avenue = trees.filter(({ source, pos }) => source === 'row' && pos.y === -5);
    expect(avenue).toHaveLength(101);
    for (const { pos } of avenue) expect((pos.x - 700) % 3).toBeCloseTo(0, 6);
  }, 60_000);

  it('plants a small wood that goes on past the edge as it is', () => {
    const wood = area({}, half - 50, half + 30);
    expect(grown([wood])[0]).toBe(wood);
    const trees = plant([wood]);
    const strip = (from: number, to: number) =>
      trees.filter(({ pos }) => half - pos.x >= from && half - pos.x < to).length / (to - from);
    expect(Math.abs(strip(0, 5) / strip(5, 40) - 1)).toBeLessThan(0.3);
  });

  it('gives its part in the tile the trees of that part, where nothing can stand past the edge', () => {
    const net = ({ rings }: Area) =>
      rings
        .map((ring) =>
          Math.abs(
            ring.slice(1).reduce((s, q, i) => s + ring[i]!.x * q.y - ring[i]!.y * q.x, 0) / 2,
          ),
        )
        .reduce((outer, hole) => outer - hole);
    // A tenth of it is a clearing past the edge.
    const wood = area({}, half - 50, half + 30, 0, 100);
    const clearing = area({}, half + 5, half + 25, 20, 60).rings[0]!;
    const list = [wood, { ...wood, rings: [...wood.rings, clearing] }, area({}, 700, half, 0, 100)];
    const [plain, cleared, cut] = plantedPastEdge(list, (p) => p, half, true) as Area[];
    expect(net(plain!)).toBeCloseTo(50 * 100, 3);
    expect(net(cleared!)).toBeCloseTo(50 * 100, 3);
    expect(net(cut!)).toBeCloseTo(300 * 100, 3);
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
    const trees = plant([wood]).filter(({ source }) => source === 'wood');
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
