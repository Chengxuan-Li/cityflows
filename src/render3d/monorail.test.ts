import { expect, test } from 'vitest';
import type { Mesh } from 'three';
import { buildCity } from '../fixtures/build-city';
import { compile } from '../network';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';
import { cityHeights } from './heights';
import { buildMonorail, guideway, monorailPiers, monorailProfiles } from './monorail';

type Line = Extract<ContextFeature, { kind: 'line' }>;
const g = guideway;
const under = g.slabM + g.girderM;

function guideways(
  lines: Omit<Line, 'kind' | 'class'>[],
  build?: (b: ReturnType<typeof buildCity>) => void,
  others: ContextFeature[] = [],
) {
  const b = buildCity('Guideway', 1);
  // A road far off, so that the city compiles.
  b.road(b.node(-2000, -2000), b.node(-1900, -2000));
  build?.(b);
  b.city.context = {
    features: [
      ...lines.map((l) => ({ kind: 'line' as const, class: 'monorail' as const, ...l })),
      ...others,
    ],
  };
  const result = compile(b.city);
  if (!result.ok) throw Error('compile');
  const heights = cityHeights(result.compiled, b.city);
  const profiles = monorailProfiles(result.compiled, b.city, heights);
  return { city: b.city, compiled: result.compiled, heights, profiles };
}
const straight = (x0: number, x1: number, y = 0): Vec2[] => [
  { x: x0, y },
  { x: x1, y },
];
/** The steepest grade between neighbouring samples of every profile. */
const steepest = (profiles: ReturnType<typeof monorailProfiles>) =>
  Math.max(
    ...profiles.flatMap((p) =>
      p.samples.slice(1).map((b, i) => Math.abs(b.z - p.samples[i]!.z) / (b.s - p.samples[i]!.s)),
    ),
  );

test('a layer 2 bridge runs 12 m up; it falls at 6% to meet a line at grade', () => {
  const alone = guideways([{ line: straight(0, 400), bridge: true, layer: 2 }]).profiles;
  expect(alone[0]!.samples.every((q) => Math.abs(q.z - 12) < 1e-9)).toBe(true);
  const { profiles } = guideways([
    { line: straight(0, 400), bridge: true, layer: 2 },
    { line: straight(400, 800) },
  ]);
  const [bridge, ground] = profiles;
  expect(ground!.samples.every((q) => Math.abs(q.z - g.groundM) < 1e-9)).toBe(true);
  expect(bridge!.samples.at(-1)!.z).toBeCloseTo(g.groundM, 6);
  // 11.5 m at 6%: the ramp is 192 m long; the bridge's far end keeps its level.
  expect(bridge!.samples[0]!.z).toBeCloseTo(12, 6);
  const at = (s: number) => bridge!.samples.find((q) => Math.abs(q.s - s) < 1e-6)!.z;
  expect(at(200)).toBeCloseTo(12, 6);
  expect(at(300)).toBeCloseTo(g.groundM + 100 * g.maxGrade, 6);
  expect(steepest(profiles)).toBeLessThanOrEqual(g.maxGrade + 1e-9);
});

test('a layer 1 bridge meets a layer 2 one with no step steeper than 6%', () => {
  const { profiles } = guideways([
    { line: straight(0, 300), bridge: true, layer: 2 },
    { line: straight(300, 600), bridge: true, layer: 1 },
  ]);
  expect(steepest(profiles)).toBeLessThanOrEqual(g.maxGrade + 1e-9);
  expect(profiles[0]!.samples.at(-1)!.z).toBeCloseTo(6, 6);
  expect(profiles[0]!.samples[0]!.z).toBeCloseTo(12, 6);
});

test('a bridge rises to clear a road under it by 4.7 m under its girder, then keeps to 6%', () => {
  // Layer 1 is 6 m, 0.35 m short of a ground road's clearance under the girder.
  const { profiles } = guideways(
    [{ line: straight(-300, 300), bridge: true, layer: 1 }],
    ({ node, road }) => road(node(0, -200), node(0, 200), { roadClass: 'primary', lanes: 2 }),
  );
  const at = (x: number) => profiles[0]!.samples.find((q) => Math.abs(q.p.x - x) < 1e-6)!.z;
  expect(at(0) - under).toBeCloseTo(g.clearanceM, 6);
  expect(at(-300)).toBeCloseTo(6, 6);
  expect(at(300)).toBeCloseTo(6, 6);
  expect(steepest(profiles)).toBeLessThanOrEqual(g.maxGrade + 1e-9);
  // A road at the bridge's own layer or above it is not under it.
  const level = guideways(
    [{ line: straight(-300, 300), bridge: true, layer: 1 }],
    ({ node, road }) => {
      road(node(0, -200, 1), node(0, 200, 1)).layer = 1;
    },
  );
  expect(level.profiles[0]!.samples.every((q) => Math.abs(q.z - 6) < 1e-9)).toBe(true);
});

test('on terrain the clearance over a road is from the ground there, not from sea level', () => {
  // Level ground 115 m up: the bridge clears the road as on flat ground, 115 m higher.
  const cols = 81,
    rows = 81,
    bytes = Buffer.alloc(cols * rows * 2);
  for (let i = 0; i < cols * rows; i++) bytes.writeInt16LE(150, 2 * i);
  const { profiles } = guideways(
    [{ line: straight(-300, 300), bridge: true, layer: 1 }],
    ({ city, node, road }) => {
      road(node(0, -200), node(0, 200), { roadClass: 'primary', lanes: 2 });
      city.terrain = {
        source: 'Test elevations',
        originM: { x: -400, y: -400 },
        cellM: 10,
        cols,
        rows,
        baseM: 100,
        heights: bytes.toString('base64'),
      };
    },
  );
  const at = (x: number) => profiles[0]!.samples.find((q) => Math.abs(q.p.x - x) < 1e-6)!;
  expect(at(0).ground).toBeCloseTo(115, 6);
  expect(at(0).z - at(0).ground - under).toBeCloseTo(g.clearanceM, 6);
  expect(at(-300).z - at(-300).ground).toBeCloseTo(6, 6);
});

test('piers every 25 m, off the roads; parallel decks share them; none on a low deck', () => {
  const lines = [
    { line: straight(0, 500), bridge: true as const, layer: 2 },
    { line: straight(0, 500, 4.5), bridge: true as const, layer: 2 },
  ];
  const built = guideways(lines, ({ node, road }) => road(node(250, -100), node(250, 100)));
  const piers = monorailPiers(built.profiles, built.compiled, built.city, built.heights);
  expect(piers.length).toBeGreaterThan(15);
  expect(piers.every((p) => p.shared)).toBe(true);
  expect(piers.every((p) => Math.abs(p.p.y - 2.25) < 1e-6)).toBe(true);
  const xs = piers.map((p) => p.p.x).sort((a, b) => a - b);
  // None on the road at x = 250 (3 m wide), the pier and a margin clear.
  expect(xs.every((x) => Math.abs(x - 250) > 1.5 + g.pierM / 2)).toBe(true);
  const gaps = xs.slice(1).map((x, i) => x - xs[i]!);
  expect(Math.max(...gaps)).toBeLessThanOrEqual(g.pierSpacingM + 2 * g.pierSlideM);
  expect(gaps.filter((d) => Math.abs(d - g.pierSpacingM) < 1e-6).length).toBeGreaterThan(10);
  expect(piers.every((p) => Math.abs(p.top - (12 - under)) < 1e-6 && p.base === 0)).toBe(true);
  // A ramp down to a line at grade: no pier where less than 2.5 m is under the girder.
  const ramp = guideways([
    { line: straight(0, 300), bridge: true, layer: 2 },
    { line: straight(300, 400) },
  ]);
  const low = monorailPiers(ramp.profiles, ramp.compiled, ramp.city, ramp.heights);
  expect(low.length).toBeGreaterThan(0);
  expect(low.every((p) => p.top >= g.lowM - 1e-6 && !p.shared)).toBe(true);
  expect(Math.max(...low.map((p) => p.p.x))).toBeLessThan(300 - (g.lowM + under - 0.5) / 0.06);
});

test('the guideway mesh stands 12 m up with its upstands; none drawn inside a building', () => {
  const built = guideways([{ line: straight(0, 200), bridge: true, layer: 2 }], ({ city }) => {
    city.context = { features: [] };
  });
  const result = buildMonorail(built.compiled, built.city, built.heights)!;
  const [deck, guide] = result.group.children as Mesh[];
  deck!.geometry.computeBoundingBox();
  guide!.geometry.computeBoundingBox();
  expect(deck!.geometry.boundingBox!.max.y).toBeCloseTo(12 + g.wallM, 6);
  expect(deck!.geometry.boundingBox!.min.y).toBeCloseTo(12 - under, 6);
  expect(guide!.geometry.boundingBox!.max.y).toBeCloseTo(12 + g.guideM, 6);
  expect(result.counts).toMatchObject({ lines: 1, deckM: 200, elevatedM: 200, hiddenM: 0 });
  // A terminal over the line's first 50 m: the deck ends at its facade, with no pier inside.
  const terminal: ContextFeature = {
    kind: 'area',
    class: 'building',
    rings: [
      [
        { x: -10, y: -30 },
        { x: 50, y: -30 },
        { x: 50, y: 30 },
        { x: -10, y: 30 },
        { x: -10, y: -30 },
      ],
    ],
    heightM: 25,
  };
  built.city.context!.features.push(terminal);
  const inside = buildMonorail(built.compiled, built.city, built.heights)!;
  expect(inside.counts.hiddenM).toBeCloseTo(50, 6);
  expect(inside.counts.deckM).toBeCloseTo(150, 6);
  expect(inside.piers.every((p) => p.p.x > 50)).toBe(true);
  // No monorail: nothing built.
  built.city.context = { features: [terminal] };
  expect(buildMonorail(built.compiled, built.city, built.heights)).toBeUndefined();
});

test('a crossover between parallel decks: one deck surface, upstands on its outer edges only', () => {
  const crossover: Vec2[] = [
    { x: 100, y: 0 },
    { x: 140, y: 4.5 },
  ];
  const built = guideways([
    { line: straight(0, 300), bridge: true, layer: 2 },
    { line: straight(0, 300, 4.5), bridge: true, layer: 2 },
    { line: crossover, bridge: true, layer: 2, sub: 'crossover' },
  ]);
  const result = buildMonorail(built.compiled, built.city, built.heights)!;
  expect(result.counts.junctions).toBe(1);
  const [deck, guide] = result.group.children as Mesh[];
  /** The triangles of `mesh` level at height `y` that hold the plan point `p`. */
  const over = (mesh: Mesh, y: number, p: Vec2) => {
    const a = mesh.geometry.getAttribute('position');
    let n = 0;
    for (let i = 0; i < a.count; i += 3) {
      const t = [0, 1, 2].map((k) => ({ x: a.getX(i + k), y: a.getZ(i + k), h: a.getY(i + k) }));
      if (t.some((v) => Math.abs(v.h - y) > 1e-3)) continue;
      const [u, v, w] = [t[0]!, t[1]!, t[2]!];
      const d = (p1: Vec2, p2: Vec2) => (p.x - p2.x) * (p1.y - p2.y) - (p1.x - p2.x) * (p.y - p2.y);
      const [d1, d2, d3] = [d(u, v), d(v, w), d(w, u)];
      const area = Math.abs(d(u, v) + d(v, w) + d(w, u));
      if (area < 1e-9) continue;
      if ((d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0)) n++;
    }
    return n;
  };
  const centres: Vec2[] = [];
  for (let x = 2.5; x < 300; x += 5) centres.push({ x, y: 0.1 }, { x, y: 4.4 });
  for (let t = 0.05; t < 1; t += 0.1) centres.push({ x: 100 + 40 * t, y: 4.5 * t });
  for (const p of centres) {
    // The running surface once (no doubled slab), and no upstand across it.
    expect(over(deck!, 12, p), `deck at ${p.x}, ${p.y}`).toBe(1);
    expect(over(deck!, 12 + g.wallM, p), `upstand at ${p.x}, ${p.y}`).toBe(0);
  }
  // The crossover's own guide rail once it has left the track's.
  expect(over(guide!, 12 + g.guideM, { x: 120, y: 2.25 })).toBeGreaterThan(0);
  // One column for each place: none within the merging distance of another.
  const piers = result.piers;
  for (const [i, p] of piers.entries())
    for (const q of piers.slice(i + 1))
      expect(Math.hypot(p.p.x - q.p.x, p.p.y - q.p.y)).toBeGreaterThanOrEqual(g.pierMergeM);
});

test('two decks crossing at one level: one pier at the crossing, its cap a lone one', () => {
  const built = guideways([
    { line: straight(-100, 100), bridge: true, layer: 2 },
    {
      line: [
        { x: 0, y: -100 },
        { x: 0, y: 100 },
      ],
      bridge: true,
      layer: 2,
    },
  ]);
  const result = buildMonorail(built.compiled, built.city, built.heights)!;
  for (const pier of result.piers)
    for (const v of [pier.p, ...pier.cap]) expect(Number.isFinite(v.x + v.y)).toBe(true);
  const crossing = result.piers.filter((p) => Math.hypot(p.p.x, p.p.y) < 1);
  expect(crossing).toHaveLength(1);
  expect(
    Math.hypot(
      crossing[0]!.cap[1].x - crossing[0]!.cap[0].x,
      crossing[0]!.cap[1].y - crossing[0]!.cap[0].y,
    ),
  ).toBeCloseTo(g.capLengthM, 6);
  const positions = (result.group.children as Mesh[]).flatMap((m) =>
    Array.from(m.geometry.getAttribute('position').array),
  );
  expect(positions.every(Number.isFinite)).toBe(true);
});

test('a deck laid along a road clears it, and stands on piers beside it', () => {
  const built = guideways(
    [{ line: straight(-250, 250), bridge: true, layer: 1 }],
    ({ node, road }) => road(node(-400, 0), node(400, 0), { roadClass: 'primary', lanes: 2 }),
  );
  const road = built.compiled.roads.find((r) =>
    r.surface.some((p) => Math.abs(p.x) < 400 && Math.abs(p.y) < 20),
  )!;
  const half = Math.max(...road.surface.map((p) => Math.abs(p.y)));
  // Over the road all along: 6 m at layer 1 is raised to the road's clearance under the girder.
  for (const q of built.profiles[0]!.samples)
    expect(q.z).toBeGreaterThanOrEqual(g.clearanceM + under - 1e-6);
  const piers = monorailPiers(built.profiles, built.compiled, built.city, built.heights);
  const xs = piers.map((p) => p.p.x).sort((a, b) => a - b);
  // No pier could stand clear under the deck; with none, the 500 m deck would span unsupported.
  expect(xs.length).toBeGreaterThanOrEqual(8);
  for (const [i, x] of [-250, ...xs, 250].entries())
    if (i) expect(x - [-250, ...xs][i - 1]!).toBeLessThanOrEqual(g.forceSpanM + g.pierSpacingM);
  // Beside the road, each under a cap that reaches across the deck.
  for (const pier of piers) {
    expect(Math.abs(pier.p.y)).toBeGreaterThan(half);
    const ys = pier.cap.map((c) => c.y);
    expect(Math.min(...ys)).toBeLessThan(-g.girderWidthM / 2);
    expect(Math.max(...ys)).toBeGreaterThan(g.girderWidthM / 2);
  }
});

test('over a building of guessed height the deck clears its roof by 4.5 m, within 6%', () => {
  const block = (x0: number, x1: number, tags: Partial<ContextFeature>): ContextFeature =>
    ({
      kind: 'area',
      class: 'building',
      sub: 'parking',
      rings: [
        [
          { x: x0, y: -20 },
          { x: x1, y: -20 },
          { x: x1, y: 20 },
          { x: x0, y: 20 },
        ],
      ],
      ...tags,
    }) as ContextFeature;
  const line = [{ line: straight(-300, 300), bridge: true as const, layer: 2 }];
  // No height and no levels: guessed at 10 m, 0.35 m under a layer 2 girder.
  const guessed = guideways(line, undefined, [block(-40, 40, {})]).profiles;
  const over = guessed[0]!.samples.filter((q) => Math.abs(q.p.x) <= 40);
  for (const q of over) expect(q.z).toBeGreaterThanOrEqual(10 + 4.5 + under - 1e-6);
  expect(over.every((q) => !q.hidden)).toBe(true);
  expect(steepest(guessed)).toBeLessThanOrEqual(g.maxGrade + 1e-9);
  expect(guessed[0]!.samples[0]!.z).toBeCloseTo(12, 6);
  // Tagged heights are taken as they are: 3 levels (9 m) under a 12 m deck.
  const tagged = guideways(line, undefined, [
    block(-40, 40, { levels: 3 } as Partial<ContextFeature>),
  ]);
  expect(tagged.profiles[0]!.samples.every((q) => Math.abs(q.z - 12) < 1e-9)).toBe(true);
});
