import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { pointInPolygon } from '../../src/geo/polyline';
import { compile } from '../../src/network';
import { buildFootbridges } from '../../src/render3d/footbridges';
import { cityHeights } from '../../src/render3d/heights';
import { walkHeight } from '../../src/render3d/walk';
import type { City, ContextFeature } from '../../src/schema';

// TASK-518: a bridge's profile comes from what it clears, measured from that obstacle's surface,
// as one deck with no sag, ramped at the permitted grade.

type Walk = NonNullable<City['walk']>;

/** A footbridge along y = 0 from x = -`reach` to `reach`, its walk nodes at `nodes` (x, layer), over
 * `features`; a street far away so the city compiles; `more` adds walk ways. */
function footbridge(
  nodes: [number, number][],
  features: ContextFeature[],
  streets: number[] = [],
  more?: (walk: Walk) => void,
) {
  const { city, node, street } = buildCity('Footbridge', 518);
  street(node(-300, 400), node(300, 400));
  for (const x of streets) street(node(x, -300), node(x, 300));
  const walk: Walk = { nodes: {}, links: {} };
  nodes.forEach(([x, layer], i) => {
    walk.nodes[`wn:${i}`] = {
      id: `wn:${i}`,
      pos: { x, y: 0 },
      layer,
      provenance: { source: 'osm' },
    };
    if (i)
      walk.links[`wl:${i}`] = {
        id: `wl:${i}`,
        from: `wn:${i - 1}`,
        to: `wn:${i}`,
        line: [walk.nodes[`wn:${i - 1}`]!.pos, walk.nodes[`wn:${i}`]!.pos],
        kind: 'footway',
        layer: 1,
        widthM: 2,
        provenance: { source: 'osm' },
      };
  });
  more?.(walk);
  city.walk = walk;
  city.context = { features };
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const net = result.compiled;
  const heights = cityHeights(net, city);
  // The deck's surface (without the paving) at x.
  const deck = (x: number) => {
    const l = net.walk.links.find((l) => {
      const xs = l.line.map((p) => p.x);
      return l.kind === 'footway' && Math.min(...xs) <= x && x <= Math.max(...xs);
    })!;
    return walkHeight(net, heights, l)({ x, y: 0 }) - 0.14;
  };
  return { city, net, heights, deck };
}

/** A river 30 m wide (`half` either side) along x = 0 (its bank area and its centre line), lowered
 * 2 m below its banks (TASK-488: 0.1 x its mean width, at most 2 m). */
const river = (
  tags: Partial<Extract<ContextFeature, { kind: 'line' }>> = {},
  half = 15,
): ContextFeature[] => [
  {
    kind: 'area',
    class: 'water',
    sub: 'river',
    rings: [
      [
        { x: -half, y: -300 },
        { x: half, y: -300 },
        { x: half, y: 300 },
        { x: -half, y: 300 },
        { x: -half, y: -300 },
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
    ...tags,
  },
];

test('T518 a footbridge over a river below its banks rises only as far as its clearance over the water asks', () => {
  // A layer-1 footbridge 80 m long, its ends on the ground. On main its deck stood at the layer's
  // 5 m whatever it crossed.
  // No boats (TASK-509's 2 m freeboard), or an untagged river (TASK-518: a 0.6 m freeboard): over
  // water 2 m down either leaves the soffit at the bank, so the deck's 0.36 m (its 0.5 m depth under
  // the 0.14 m paving) is all it rises over the river.
  for (const tags of [{ boat: false }, {}]) {
    const low = footbridge(
      [
        [-40, 0],
        [40, 0],
      ],
      river(tags),
    );
    for (const x of [-14, -5, 0, 5, 14]) expect(low.deck(x)).toBeCloseTo(0.36, 6);
    expect(Math.max(...[-30, -20, 20, 30].map(low.deck))).toBeLessThanOrEqual(0.36 + 1e-9);
    expect(low.heights.walks.some(Boolean)).toBe(true);
  }

  // A class IV waterway asks 5.25 m over its water, not over its bank: 5.25 - 2 + 0.36 = 3.61 m.
  const navigable = footbridge(
    [
      [-80, 0],
      [80, 0],
    ],
    river({ cemt: 'IV' }),
  );
  for (const x of [-14, 0, 14]) expect(navigable.deck(x)).toBeCloseTo(3.61, 6);
  // Ramps at 6% (DIN 18040) where there is room: the deck reaches the ground 60 m out.
  let steepest = 0;
  for (let x = -79; x <= 80; x++)
    steepest = Math.max(steepest, Math.abs(navigable.deck(x) - navigable.deck(x - 1)));
  expect(steepest).toBeLessThanOrEqual(0.06 + 1e-6);
  expect(navigable.deck(-80)).toBe(0);
  expect(navigable.deck(-78)).toBeLessThan(0.05);
});

test('T518 a footbridge over two roads and the river between them is one deck with no sag', () => {
  // The footbridge is mapped as two layer-1 links whose shared node, over the river, the importer
  // put on the ground (it read a ground way there first). On main each link was a hump of its own,
  // dipping to the ground over the river and through the roads' traffic on the way.
  const { deck, net } = footbridge(
    [
      [-130, 0],
      [0, 0],
      [130, 0],
    ],
    river({ boat: false }),
    [-30, 30],
  );
  // 4.7 m over each road (TASK-509's road clearance), and the deck's 0.36 m.
  const need = 4.7 + 0.36;
  const overRoad = (x: number) =>
    net.roads.some(
      (r) => r.grade === 0 && pointInPolygon({ x, y: 0 }, [...r.surface, r.surface[0]!]),
    );
  expect(overRoad(-30) && overRoad(30)).toBe(true);
  for (let x = -40; x <= 40; x += 0.5)
    if (overRoad(x)) expect(deck(x)).toBeGreaterThanOrEqual(need - 1e-6);
  // Level between the roads, not a hump and a dip, and it falls monotonically to each landing.
  for (let x = -25; x <= 25; x++) expect(deck(x)).toBeCloseTo(need, 6);
  for (let x = -129; x <= -31; x++) {
    expect(deck(x)).toBeGreaterThanOrEqual(deck(x - 1) - 1e-9);
    expect(deck(x) - deck(x - 1)).toBeLessThanOrEqual(0.06 + 1e-6);
  }
  for (let x = 31; x <= 130; x++) {
    expect(deck(x)).toBeLessThanOrEqual(deck(x - 1) + 1e-9);
    expect(deck(x - 1) - deck(x)).toBeLessThanOrEqual(0.06 + 1e-6);
  }
  expect(deck(-130)).toBe(0);
});

test('T518 a deck holds its clearance across the drawn edge of the water between two samples', () => {
  // The river's edge at x = +-15.3 falls between the deck's 1 m samples at 15 and 16. The deck at
  // exactly its need over the water (3.61 m, class IV) holds it out to the first sample on the bank,
  // so it does not dip below it over the last 0.3 m of water.
  const { deck } = footbridge(
    [
      [-80, 0],
      [80, 0],
    ],
    river({ cemt: 'IV' }, 15.3),
  );
  for (let x = -15.3; x <= 15.3 + 1e-9; x += 0.1)
    expect(deck(x)).toBeGreaterThanOrEqual(3.61 - 1e-6);
});

test('T518 a structure that cannot clear a road beneath it but by a wall keeps one profile, its ramps at most 1:2', () => {
  // The footbridge lands 5 m past each of two streets either side of the river (their surfaces
  // reach 1.5 to 8.5 m from the landings). Clearing them by 4.7 m would take a ramp of 3:1 from the
  // landing. TASK-518's first round held such a structure at its grade profile; now it gives up that
  // road's clearance down to what the landings allow at 1:2 and still takes one level deck.
  const { deck, heights, net } = footbridge(
    [
      [-45, 0],
      [45, 0],
    ],
    river({ boat: false }),
    [-40, 40],
  );
  expect(heights.walks.some(Boolean)).toBe(true);
  for (let x = -45; x <= 45; x += 0.5)
    expect(deck(x)).toBeLessThanOrEqual(0.5 * (45 - Math.abs(x)) + 1e-6);
  // Level between the streets: no sag over the river.
  const top = deck(0);
  expect(top).toBeGreaterThan(2);
  for (let x = -36; x <= 36; x++) expect(deck(x)).toBeCloseTo(top, 6);
  // Over the streets' surfaces, as high as the landings allow, or the full clearance.
  const overRoad = (x: number) =>
    net.roads.some(
      (r) => r.grade === 0 && pointInPolygon({ x, y: 0 }, [...r.surface, r.surface[0]!]),
    );
  for (let x = -44; x <= 44; x += 0.5)
    if (overRoad(x))
      expect(deck(x)).toBeGreaterThanOrEqual(
        Math.min(4.7 + 0.36, 0.5 * (45 - Math.abs(x)) - 0.5) - 1e-6,
      );
});

test('T518 a low deck over lowered water keeps its railings, and covers a covered way beneath it', () => {
  // Over a `boat=no` river 2 m below its banks the deck stands 0.5 m above the bank (0.36 m and the
  // paving), 2.5 m above the water: its railings follow the drop to the water (TASK-262: an open
  // edge 1 m up), not to the bank.
  const low = footbridge(
    [
      [-40, 0],
      [40, 0],
    ],
    river({ boat: false }),
  );
  const railed = buildFootbridges(low.net, low.city, low.heights).counts;
  expect(railed.railings).toBe(2);
  expect(railed.railingM).toBeGreaterThanOrEqual(2 * 28);
  expect(railed.railingM).toBeLessThanOrEqual(2 * 32);

  // A covered way at grade crosses under a class IV footbridge's ramp where the deck's underside is
  // 0.6 m above it: the deck is its cover, so its light canopy (3 m up) stops either side of the
  // deck instead of running through it.
  const covered = footbridge(
    [
      [-80, 0],
      [80, 0],
    ],
    river({ cemt: 'IV' }),
    [],
    (walk) => {
      for (const [id, y] of [
        ['wn:c0', -10],
        ['wn:c1', 10],
      ] as const)
        walk.nodes[id] = { id, pos: { x: 62.5, y }, layer: 0, provenance: { source: 'osm' } };
      walk.links['wl:c'] = {
        id: 'wl:c',
        from: 'wn:c0',
        to: 'wn:c1',
        line: [walk.nodes['wn:c0']!.pos, walk.nodes['wn:c1']!.pos],
        kind: 'footway',
        layer: 0,
        widthM: 2,
        covered: true,
        provenance: { source: 'osm' },
      };
    },
  );
  const under = covered.deck(62.5) + 0.14 - 0.5;
  expect(under).toBeGreaterThan(0.14 + 0.3);
  expect(under).toBeLessThan(0.14 + 1 - 0.5);
  const { counts } = buildFootbridges(covered.net, covered.city, covered.heights);
  expect(counts.lightCanopies).toBe(1);
  expect(counts.lightCanopyM2).toBeGreaterThanOrEqual(30);
  expect(counts.lightCanopyM2).toBeLessThanOrEqual(37);
});
