import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import { buildFootbridges } from '../../src/render3d/footbridges';
import { cityHeights } from '../../src/render3d/heights';
import { walkHeight } from '../../src/render3d/walk';
import type { City, ContextFeature } from '../../src/schema';

// TASK-519: a path at grade along a river dips under a deck too low to walk under, down toward the
// water, within the river's corridor and as far as its pins and the water allow.

type Walk = NonNullable<City['walk']>;

/** A river 30 m wide along x = 0, 2 m below its banks (TASK-488), under a 3.5 m height limit: a
 * footbridge over it (layer 1, y = 0, x from -80 to 80) holds 1.5 m over the bank out to the first
 * sample past the water's edge (TASK-518) and ramps down at 6% from there. */
const river: ContextFeature[] = [
  {
    kind: 'area',
    class: 'water',
    sub: 'river',
    rings: [
      [
        { x: -15, y: -300 },
        { x: 15, y: -300 },
        { x: 15, y: 300 },
        { x: -15, y: 300 },
        { x: -15, y: -300 },
      ],
    ],
  },
  {
    kind: 'line',
    class: 'waterway',
    sub: 'river',
    line: [
      { x: 0, y: -300 },
      { x: 0, y: 300 },
    ],
    maxheightM: 3.5,
  },
];

/** The footbridge, and footways at grade along y through `paths` (each a list of [x, y] nodes);
 * `steps` are stairs between two such nodes. */
function city(paths: [number, number][][], steps: [number, number][][] = []) {
  const { city, node, street } = buildCity('Bank paths', 519);
  street(node(-300, 400), node(300, 400));
  const walk: Walk = { nodes: {}, links: {} };
  const nodeAt = (x: number, y: number, layer = 0) => {
    const id = `wn:${x},${y}`;
    walk.nodes[id] ??= { id, pos: { x, y }, layer, provenance: { source: 'osm' } };
    return walk.nodes[id];
  };
  const link = (
    id: string,
    a: [number, number],
    b: [number, number],
    kind: 'footway' | 'steps',
    layer: number,
  ) => {
    const from = nodeAt(...a),
      to = nodeAt(...b);
    walk.links[id] = {
      id,
      from: from.id,
      to: to.id,
      line: [from.pos, to.pos],
      kind,
      layer,
      widthM: 2,
      provenance: { source: 'osm' },
    };
  };
  link('wl:bridge', [-80, 0], [80, 0], 'footway', 1);
  paths.forEach((nodes, k) =>
    nodes.slice(1).forEach((b, i) => link(`wl:p${k}-${i}`, nodes[i]!, b, 'footway', 0)),
  );
  steps.forEach(([a, b], k) => link(`wl:s${k}`, a!, b!, 'steps', 0));
  city.walk = walk;
  city.context = { features: river };
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const net = result.compiled;
  const heights = cityHeights(net, city);
  const linkOf = (id: string) => net.walk.links.find((l) => l.id.split('/')[0] === id)!;
  /** A path's floor (its paving less 0.14 m) at `y` on the link `id`. */
  const floor = (id: string, y: number) => {
    const l = linkOf(id);
    return walkHeight(net, heights, l)({ x: l.line[0]!.x, y }) - 0.14;
  };
  const report = (id: string) => heights.bankPaths.filter((c) => c.link === linkOf(id).idx);
  return { net, heights, linkOf, floor, report, city };
}

test('T519 a path along lowered water under a low deck dips to its headroom', () => {
  // A footway 1 m from the water's edge, its ends 60 m away. The deck's underside is 1.5 m above
  // the bank there: 1.36 m of headroom over the paving at grade, 2.3 m needed.
  const {
    heights,
    floor,
    report,
    linkOf,
    net,
    city: c,
  } = city([
    [
      [16, -60],
      [16, 60],
    ],
  ]);
  const [crossing] = report('wl:p0-0');
  expect(crossing).toMatchObject({ deck: 'wl:bridge/1', needM: 2.3, corridor: true });
  expect(crossing!.beforeM).toBeCloseTo(1.36, 2);
  expect(crossing!.afterM).toBeGreaterThanOrEqual(2.3 - 0.01);
  expect(crossing!.cappedBy).toBeUndefined();
  // Never nearer the water than its freeboard (2 m down, 0.6 m), at 6% at most, at grade at its ends.
  expect(crossing!.aboveWaterM).toBeGreaterThanOrEqual(0.6);
  expect(floor('wl:p0-0', 0)).toBeCloseTo(-0.94, 2);
  expect(floor('wl:p0-0', -60)).toBe(0);
  expect(floor('wl:p0-0', 60)).toBe(0);
  for (let y = -59; y <= 60; y++)
    expect(Math.abs(floor('wl:p0-0', y) - floor('wl:p0-0', y - 1))).toBeLessThanOrEqual(
      0.06 + 1e-6,
    );
  // Held at its depth past the deck, so the rounding leaves the headroom over the deck's width (2 m,
  // and the path's half width either side); the sag is rounded beyond.
  for (const y of [-2, -1, 0, 1, 2]) expect(floor('wl:p0-0', y)).toBeCloseTo(-0.94, 2);
  // Walkers on it follow the dip; the deck above is untouched.
  expect(heights.bankWalkAt({ x: 16, y: 0 })).toBeCloseTo(-0.94, 2);
  expect(heights.bridgeWalkAt({ x: 16, y: 0 })).toBeCloseTo(1.86, 2);
  // In a cut: the ground opens over it, and a retaining edge stands either side.
  const { counts, opensGround } = buildFootbridges(net, c, heights);
  expect(opensGround).toBe(true);
  expect(counts.bankCuts).toBe(1);
  expect(counts.bankWallM).toBeGreaterThan(2 * 20);
  expect(heights.walks[linkOf('wl:p0-0').idx]).toBeDefined();
});

test('T519 a pin near the deck caps the dip at the grade from it, and the shortfall is reported', () => {
  // Stairs land on the path 10 m from the deck's centre line: the path holds its grade there, so it
  // dips at most 6% of the distance from them.
  const { floor, report } = city(
    [
      [
        [16, -60],
        [16, 10],
        [16, 60],
      ],
    ],
    [
      [
        [16, 10],
        [24, 10],
      ],
    ],
  );
  expect(floor('wl:p0-1', 10)).toBe(0);
  for (let y = -2; y <= 2; y += 0.5)
    expect(floor('wl:p0-0', y)).toBeGreaterThanOrEqual(-0.06 * (10 - y) - 1e-6);
  expect(floor('wl:p0-0', 0)).toBeLessThan(-0.35);
  const [crossing] = report('wl:p0-0');
  expect(crossing).toMatchObject({ corridor: true, cappedBy: 'stairs' });
  expect(crossing!.afterM).toBeLessThan(2.3 - 0.3);
  expect(crossing!.afterM - crossing!.beforeM).toBeGreaterThanOrEqual(0.3);
  expect(crossing!.shallowM).toBeUndefined();
});

test('T519 a dip that wins less than 0.3 m is dropped and reported', () => {
  // Stairs 6 m from the deck's centre line: the grade from them allows about 0.25 m under the deck,
  // which changes nobody's fit, so the path stays at grade.
  const { floor, report, heights, linkOf } = city(
    [
      [
        [16, -60],
        [16, 6],
        [16, 60],
      ],
    ],
    [
      [
        [16, 6],
        [24, 6],
      ],
    ],
  );
  for (let y = -10; y <= 10; y++) expect(floor('wl:p0-0', y)).toBe(0);
  expect(heights.walks[linkOf('wl:p0-0').idx]).toBeUndefined();
  expect(heights.bankDips.size).toBe(0);
  const [crossing] = report('wl:p0-0');
  expect(crossing).toMatchObject({ corridor: true, cappedBy: 'stairs' });
  expect(crossing!.afterM).toBeCloseTo(crossing!.beforeM, 6);
  expect(crossing!.shallowM).toBeGreaterThan(0.1);
  expect(crossing!.shallowM).toBeLessThan(0.3);
});

test('T519 a path outside the corridor is not lowered, only reported', () => {
  // 20 m from the water's edge (the corridor reaches 14 m beside a river this wide), under the
  // deck's ramp where its underside is 0.4 m above the bank.
  const { heights, floor, report, linkOf } = city([
    [
      [35, -60],
      [35, 60],
    ],
  ]);
  const [crossing] = report('wl:p0-0');
  expect(crossing).toMatchObject({ corridor: false, cappedBy: 'corridor' });
  expect(crossing!.afterM).toBe(crossing!.beforeM);
  expect(crossing!.beforeM).toBeLessThan(1);
  expect(heights.walks[linkOf('wl:p0-0').idx]).toBeUndefined();
  for (const y of [-5, 0, 5]) expect(floor('wl:p0-0', y)).toBe(0);
});

test('T519 a path joining a dipped path ramps down to meet it, and no wall crosses its mouth', () => {
  // A footway joins the bank path from the land side 12 m from the deck, inside the corridor; its
  // far end is a dead end 10 m away, at grade.
  const {
    net,
    heights,
    linkOf,
    city: c,
  } = city([
    [
      [16, -60],
      [16, 12],
      [16, 60],
    ],
    [
      [16, 12],
      [26, 12],
    ],
  ]);
  const at = (id: string, p: { x: number; y: number }) =>
    walkHeight(net, heights, linkOf(id))(p) - 0.14;
  const node = { x: 16, y: 12 };
  // No step: the three links meet at one height, below the ground.
  expect(at('wl:p0-0', node)).toBeLessThan(-0.2);
  expect(at('wl:p0-1', node)).toBeCloseTo(at('wl:p0-0', node), 6);
  expect(at('wl:p1-0', node)).toBeCloseTo(at('wl:p0-0', node), 6);
  // The joining path carries the dip at 6% at most up to its dead end at grade.
  expect(heights.bankDips.has(linkOf('wl:p1-0').idx)).toBe(true);
  expect(at('wl:p1-0', { x: 26, y: 12 })).toBe(0);
  for (let x = 17; x <= 26; x++)
    expect(
      Math.abs(at('wl:p1-0', { x, y: 12 }) - at('wl:p1-0', { x: x - 1, y: 12 })),
    ).toBeLessThanOrEqual(0.06 + 1e-6);
  // The bank path's cut walls stop at the mouth (x = 17, y from 11 to 13): nothing of the walls or
  // their coping stands across it.
  const { group, inCut } = buildFootbridges(net, c, heights);
  // The opening, which TASK-524's snow banks keep off: over the dipped paving, not beside it.
  expect(inCut({ x: 16, y: 5 })).toBe(true);
  expect(inCut({ x: 18, y: 5 })).toBe(false);
  expect(inCut({ x: 16, y: 55 })).toBe(false);
  const across: number[][] = [];
  group.traverse((o) => {
    const geometry = (
      o as { geometry?: { attributes?: { position?: { array: ArrayLike<number> } } } }
    ).geometry;
    const p = geometry?.attributes?.position?.array;
    if (!p || o.name === 'bank cut footprint') return;
    for (let i = 0; i < p.length; i += 3)
      if (Math.abs(p[i]! - 17) < 0.02 && p[i + 2]! > 11.2 && p[i + 2]! < 12.8)
        across.push([p[i]!, p[i + 1]!, p[i + 2]!]);
  });
  expect(across).toEqual([]);
});
