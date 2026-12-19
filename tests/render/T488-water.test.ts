import { Color, Matrix4, Vector3, type BufferGeometry, type InstancedMesh, type Mesh } from 'three';
import { expect, test } from 'vitest';
import { pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import type { ContextFeature, Road, WalkLink } from '../../src/schema';
import { mapPalettes } from '../../src/render/style';
import { buildWater, smoothRing } from '../../src/render3d/water';
import { drawContext } from '../../src/render/layers/context';

// TASK-488: water below the land behind a bank inside the water polygon's edge.

const rectangle = (x: number, y: number, width: number, depth: number): Vec2[] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + depth },
  { x, y: y + depth },
  { x, y },
];
const road = (line: Vec2[]) => ({ 'r:1': { centerline: line } as Road });
const water = (ring: Vec2[], sub?: string): ContextFeature => ({
  kind: 'area',
  class: 'water',
  rings: [ring],
  ...(sub && { sub }),
});
const vertices = (geometry: BufferGeometry) => {
  const p = geometry.getAttribute('position'),
    c = geometry.getAttribute('color');
  return Array.from({ length: p.count }, (_, i) => ({
    at: { x: p.getX(i), y: p.getZ(i) },
    height: p.getY(i),
    colour: new Color(c.getX(i), c.getY(i), c.getZ(i)),
  }));
};
const same = (a: Color, b: number) => a.getHex() === new Color(b).getHex();

test('T488 a river lies below the ground, walled beside a road and sloped elsewhere, inside its edge', () => {
  // A 40 m river along x; a road runs 8 m north of its north edge, nothing beside the south edge.
  const river = rectangle(0, 0, 200, 40);
  const palette = mapPalettes.light;
  const { body, footprint, stats } = buildWater(
    road([
      { x: 0, y: -8 },
      { x: 200, y: -8 },
    ]),
    [water(river)],
    palette,
  );
  const all = vertices(body.geometry);
  for (const v of all) {
    expect(pointInPolygon(v.at, river), JSON.stringify(v.at)).toBe(true);
    expect(v.height).toBeLessThanOrEqual(-0.04 + 1e-6);
  }
  const surface = all.filter((v) => same(v.colour, palette.context.water));
  expect(Math.max(...surface.map((v) => v.height))).toBeCloseTo(-2);
  expect(stats.wallM).toBeGreaterThanOrEqual(200);
  expect(stats.slopeM).toBeGreaterThanOrEqual(200);
  // The north edge is a vertical wall under a coping 0.45 m deep, its face 6 cm back under it; the
  // south slope's foot reaches 3 to 9 m in (a drop of 2 m, its run varying along the bank), below
  // the surface.
  const walls = all.filter((v) => same(v.colour, palette.context.waterWall));
  expect(walls.some((v) => Math.abs(v.at.y - 0.39) < 1e-3 && v.height < -2)).toBe(true);
  const copings = all.filter((v) => same(v.colour, palette.context.waterCoping));
  expect(copings.some((v) => Math.abs(v.at.y) < 1e-6 && v.at.x > 50 && v.at.x < 150)).toBe(true);
  const feet = all.filter((v) => v.at.y > 20 && v.at.x > 20 && v.at.x < 180 && v.height < -2.5);
  expect(Math.min(...feet.map((v) => 40 - v.at.y))).toBeGreaterThan(3);
  expect(Math.max(...feet.map((v) => 40 - v.at.y))).toBeLessThan(9);
  expect(new Set(feet.map((v) => Math.round(v.at.y * 10))).size).toBeGreaterThan(5);
  // Grass down the slope (greener than the canvas it comes from), darker damp earth at the
  // waterline (and the land's colour at its top).
  const green = (c: Color) => c.g - Math.max(c.r, c.b);
  const slopes = all.filter((v) => v.at.y > 30 && v.height > -1.7 && v.height < -0.3);
  expect(slopes.some((v) => green(v.colour) > green(new Color(palette.background)))).toBe(true);
  const waterline = all.filter(
    (v) => v.at.y > 30 && Math.abs(v.height + 2) < 1e-6 && !same(v.colour, palette.context.water),
  );
  expect(waterline.length).toBeGreaterThan(0);
  for (const v of waterline)
    expect(v.colour.getHSL({ h: 0, s: 0, l: 0 }).l).toBeLessThan(
      new Color(palette.background).getHSL({ h: 0, s: 0, l: 0 }).l * 0.75,
    );
  expect(
    all.some(
      (v) =>
        Math.abs(v.at.y - 40) < 1e-6 &&
        Math.abs(v.height + 0.04) < 1e-6 &&
        same(v.colour, palette.background),
    ),
  ).toBe(true);
  expect(footprint.geometry.getAttribute('position').count).toBeGreaterThan(0);
});

/** How far a vertex lies in from a rectangle's edge. */
const inFrom = (at: Vec2, width: number, depth: number) =>
  Math.min(at.x, width - at.x, at.y, depth - at.y);

test('T488 two touching water areas have no bank between them', () => {
  const { body, stats } = buildWater(
    {},
    [water(rectangle(0, 0, 100, 30)), water(rectangle(100, 0, 100, 30))],
    mapPalettes.light,
  );
  expect(stats.rings).toBe(1);
  // The bank's top (its shoulder and the rounded corners included) keeps to the outer edge.
  for (const v of vertices(body.geometry))
    if (v.height > -0.1) expect(inFrom(v.at, 200, 30), JSON.stringify(v.at)).toBeLessThan(3);
});

test('T488 a waterway inside a water area makes no bank, whichever way either winds', () => {
  const along = [
    { x: 10, y: 15 },
    { x: 190, y: 15 },
  ];
  for (const line of [along, [...along].reverse()])
    for (const ring of [rectangle(0, 0, 200, 30), [...rectangle(0, 0, 200, 30)].reverse()]) {
      const { body, stats } = buildWater(
        {},
        [water(ring), { kind: 'line', class: 'waterway', line }],
        mapPalettes.light,
      );
      expect(stats.rings).toBe(1);
      for (const v of vertices(body.geometry))
        if (v.height > -0.1) expect(inFrom(v.at, 200, 30)).toBeLessThan(3);
    }
});

test('T488 a basin is walled with nothing beside it; a pond is sloped', () => {
  const palette = mapPalettes.dark;
  const basin = buildWater({}, [water(rectangle(0, 0, 60, 40), 'basin')], palette);
  expect(basin.stats.slopeM).toBe(0);
  // All 200 m of its edge, less what rounding its four corners saves.
  expect(basin.stats.wallM).toBeGreaterThan(185);
  expect(basin.stats.wallM).toBeLessThan(200);
  expect(vertices(basin.body.geometry).some((v) => same(v.colour, palette.context.waterWall))).toBe(
    true,
  );
  const pond = buildWater({}, [water(rectangle(0, 0, 60, 40), 'pond')], palette);
  expect(pond.stats.wallM).toBe(0);
  // A slope: bank between the land and the water more than a metre in from the edge.
  expect(
    vertices(pond.body.geometry).some(
      (v) => v.height > -1.5 && v.height < -0.3 && inFrom(v.at, 60, 40) > 1,
    ),
  ).toBe(true);
});

test('T488 a slope never reaches across a narrow neck: every bank vertex stays in the water', () => {
  // A 100 m lake with a 3 m channel 40 m long: the lake's mean width sets 8 m slopes, wider than
  // the channel, so its feet are shortened.
  const lake: Vec2[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 48.5 },
    { x: 140, y: 48.5 },
    { x: 140, y: 51.5 },
    { x: 100, y: 51.5 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
    { x: 0, y: 0 },
  ];
  const { body, stats, levels } = buildWater({}, [water(lake)], mapPalettes.light);
  expect(stats.shortened).toBeGreaterThan(0);
  // In the water as mapped, or as rounded (the rounding takes the land's corners off).
  const rounded = [...levels[0]!.ring, levels[0]!.ring[0]!];
  for (const v of vertices(body.geometry))
    expect(
      pointInPolygon(v.at, lake, 1e-3) || pointInPolygon(v.at, rounded, 1e-3),
      JSON.stringify(v.at),
    ).toBe(true);
});

// Phases 3 and 4.

test('T488 a waterway with no width is drawn by its class in 2D', () => {
  const line = [
    { x: 0, y: 0 },
    { x: 20, y: 0 },
  ];
  for (const [sub, width] of [
    ['river', 6],
    ['canal', 8],
    ['stream', 2],
    [undefined, 2],
  ] as const) {
    const layer = drawContext([{ kind: 'line', class: 'waterway', line, ...(sub && { sub }) }]);
    expect(layer.container.children[0]!.getLocalBounds().height, sub).toBeCloseTo(width);
    layer.container.destroy({ children: true, context: true });
  }
});

test('T488 a pier stands over the water on piles (owner 2026-12-19); a beach slopes in sand', () => {
  const palette = mapPalettes.light;
  const sea = water(rectangle(0, 0, 200, 100), 'sea');
  const pierRing = rectangle(90, -5, 20, 60);
  const pier: ContextFeature = {
    kind: 'area',
    class: 'landuse',
    sub: 'pier',
    rings: [pierRing],
  };
  const beach: ContextFeature = {
    kind: 'area',
    class: 'landuse',
    sub: 'beach',
    rings: [rectangle(-5, 60, 60, 45)],
  };
  const { body, footprint, levels, stats } = buildWater({}, [sea, pier, beach], palette);
  // The water runs on under the pier; the beach is cut out of it.
  const mask = footprint.geometry.getAttribute('position');
  let underPier = false;
  for (let i = 0; i < mask.count; i += 3) {
    const tri = [0, 1, 2].map((k) => ({ x: mask.getX(i + k), y: mask.getZ(i + k) }));
    if (pointInPolygon({ x: 100, y: 30 }, [...tri, tri[0]!])) underPier = true;
    const centre = {
      x: (mask.getX(i) + mask.getX(i + 1) + mask.getX(i + 2)) / 3,
      y: (mask.getZ(i) + mask.getZ(i + 1) + mask.getZ(i + 2)) / 3,
    };
    expect(pointInPolygon(centre, rectangle(-5, 60, 60, 45))).toBe(false);
  }
  expect(underPier).toBe(true);
  // A deck at the bank's level, a fascia under it, and piles from it into the water.
  expect(stats).toMatchObject({ docks: 1 });
  const deck = body.getObjectByName('dock decks') as Mesh;
  const tops = vertices(deck.geometry).filter((v) =>
    same(v.colour, palette.context.landuseSub.pier!),
  );
  expect(tops.length).toBeGreaterThan(0);
  for (const v of tops) expect(v.height).toBeCloseTo(-0.01, 6);
  expect(Math.min(...vertices(deck.geometry).map((v) => v.height))).toBeCloseTo(-0.31, 6);
  const piles = body.getObjectByName('dock piles') as InstancedMesh;
  // Along the 60 m sides every 3 m and the 20 m end, where the water runs under them.
  expect(piles.count).toBe(stats.piles);
  expect(piles.count).toBeGreaterThan(40);
  const level = levels[0]!.y;
  const matrix = new Matrix4(),
    at = new Vector3(),
    scale = new Vector3();
  for (let i = 0; i < piles.count; i++) {
    piles.getMatrixAt(i, matrix);
    at.setFromMatrixPosition(matrix);
    scale.setFromMatrixScale(matrix);
    expect(pointInPolygon({ x: at.x, y: at.z }, rectangle(0, 0, 200, 100))).toBe(true);
    expect(at.y + scale.y / 2).toBeCloseTo(-0.31, 6);
    expect(at.y - scale.y / 2).toBeCloseTo(level - 0.6, 6);
  }
  // No wall stands on the pier's sides (x = 90 and 110) out in the water.
  const all = vertices(body.geometry);
  expect(
    all.some(
      (v) =>
        same(v.colour, palette.context.waterCoping) && v.at.x === 90 && v.at.y > 10 && v.at.y < 50,
    ),
  ).toBe(false);
  expect(
    all.some(
      (v) =>
        same(v.colour, palette.context.landuseSub.beach!) &&
        v.at.y <= 60 &&
        v.at.x > 10 &&
        v.at.x < 50,
    ),
  ).toBe(true);
});

test('T488 an island in a lake keeps a hole in the surface and a bank round it', () => {
  const lake: ContextFeature = {
    kind: 'area',
    class: 'water',
    sub: 'lake',
    rings: [rectangle(0, 0, 200, 200), rectangle(80, 80, 40, 40)],
  };
  const { body, footprint, stats } = buildWater({}, [lake], mapPalettes.light);
  expect(stats.rings).toBe(2);
  const mask = footprint.geometry.getAttribute('position');
  let covered = 0;
  for (let i = 0; i < mask.count; i += 3)
    covered +=
      Math.abs(
        (mask.getX(i + 1) - mask.getX(i)) * (mask.getZ(i + 2) - mask.getZ(i)) -
          (mask.getZ(i + 1) - mask.getZ(i)) * (mask.getX(i + 2) - mask.getX(i)),
      ) / 2;
  // All of the lake, and the island's corners the rounding took off.
  expect(covered).toBeGreaterThan(200 * 200 - 40 * 40 - 1e-6);
  expect(covered).toBeLessThan(200 * 200 - 40 * 40 + 40);
  // The island's shore slopes away from it, into the lake.
  expect(
    vertices(body.geometry).some(
      (v) => v.height < -2 && v.at.x < 80 && v.at.y > 80 && v.at.y < 120,
    ),
  ).toBe(true);
});

// Smooth banks: rounded plans, eased natural slopes, coped walls, and which is which.

const turnAt = (ring: readonly Vec2[], i: number) => {
  const a = ring[(i + ring.length - 1) % ring.length]!,
    p = ring[i]!,
    b = ring[(i + 1) % ring.length]!;
  const d1 = Math.atan2(p.y - a.y, p.x - a.x),
    d2 = Math.atan2(b.y - p.y, b.x - p.x);
  return Math.abs(Math.atan2(Math.sin(d2 - d1), Math.cos(d2 - d1)));
};

test('a corner is rounded by an arc within its limit of the corner; a limit of 0 (beside a pier) keeps it', () => {
  const square = rectangle(0, 0, 100, 100).slice(0, -1);
  const rounded = smoothRing(square, 40, () => 2);
  // No corner left: every turn a step of the arc, 10 degrees at most.
  for (let i = 0; i < rounded.length; i++)
    expect(turnAt(rounded, i)).toBeLessThan((10.01 * Math.PI) / 180);
  // The arc passes 2 m from each corner (its steps a little further), and nothing moves out of
  // the square.
  const near = Math.min(...rounded.map((p) => Math.hypot(p.x, p.y)));
  expect(near).toBeGreaterThan(1.9);
  expect(near).toBeLessThan(2.1);
  for (const p of rounded) expect(pointInPolygon(p, rectangle(0, 0, 100, 100), 1e-6)).toBe(true);
  expect(smoothRing(square, 40, () => 0)).toEqual(square);
});

test('the rounding gives the corners it takes off the water back as land: the footprint covers the outline', () => {
  const basin = rectangle(0, 0, 60, 40);
  const { footprint, body, stats } = buildWater({}, [water(basin, 'basin')], mapPalettes.light);
  expect(stats.apronM2).toBeGreaterThan(1);
  const mask = footprint.geometry.getAttribute('position');
  let covered = 0;
  for (let i = 0; i < mask.count; i += 3)
    covered +=
      Math.abs(
        (mask.getX(i + 1) - mask.getX(i)) * (mask.getZ(i + 2) - mask.getZ(i)) -
          (mask.getZ(i + 1) - mask.getZ(i)) * (mask.getX(i + 2) - mask.getX(i)),
      ) / 2;
  expect(Math.abs(covered - 60 * 40)).toBeLessThan(0.5);
  // At the ground's level, in the canvas's colour, at the corner itself.
  expect(
    vertices(body.geometry).some(
      (v) =>
        v.at.x === 0 &&
        v.at.y === 0 &&
        Math.abs(v.height + 0.04) < 1e-6 &&
        same(v.colour, mapPalettes.light.background),
    ),
  ).toBe(true);
});

test('a natural bank eases down: level at the top, steepest midway, gentler at the toe, with smooth shading', () => {
  const { body } = buildWater({}, [water(rectangle(0, 0, 200, 40), 'river')], mapPalettes.light);
  const p = body.geometry.getAttribute('position'),
    n = body.geometry.getAttribute('normal');
  // The profile across the south bank at x = 100 (y = 40 at the top), from its normals.
  const profile = new Map<number, number>();
  for (let i = 0; i < p.count; i++)
    if (Math.abs(p.getX(i) - 100) < 3 && p.getZ(i) > 31.9 && p.getY(i) > -2.65)
      profile.set(Math.round((40 - p.getZ(i)) * 100) / 100, n.getY(i));
  const rows = [...profile].sort((a, b) => a[0] - b[0]);
  expect(rows[0]![0]).toBe(0);
  expect(rows[0]![1]).toBeGreaterThan(0.95);
  const steepest = Math.min(...rows.map(([, up]) => up));
  // A drop of 1.96 m to the water over 3 to 7 m (shaded at 0.6 of its gradient): a normal under
  // 0.97 up somewhere midway, and the toe at the waterline flatter than that.
  expect(steepest).toBeLessThan(0.97);
  expect(rows.findIndex(([, up]) => up === steepest)).toBeGreaterThan(0);
  expect(rows.at(-2)![1]).toBeGreaterThan(steepest);
});

test('green land at the edge slopes the bank though a road runs near; a paved walk at the edge walls it; a canal is walled unless green', () => {
  const palette = mapPalettes.light;
  const river = water(rectangle(0, 0, 200, 40), 'river');
  const nearRoad = road([
    { x: 0, y: -10 },
    { x: 200, y: -10 },
  ]);
  const meadow: ContextFeature = {
    kind: 'area',
    class: 'green',
    sub: 'meadow',
    rings: [rectangle(0, -9, 200, 9)],
  };
  // TASK-488's rule alone walls the north edge (the road 10 m off); the meadow between slopes it.
  expect(buildWater(nearRoad, [river], palette).stats.wallM).toBeGreaterThan(190);
  expect(buildWater(nearRoad, [river, meadow], palette).stats.wallM).toBeLessThan(10);
  // A promenade along the edge walls it, meadow or not.
  const promenade = {
    id: 'w:1',
    from: 'wn:1',
    to: 'wn:2',
    kind: 'footway',
    line: [
      { x: 0, y: -1.5 },
      { x: 200, y: -1.5 },
    ],
  } as WalkLink;
  expect(buildWater(nearRoad, [river, meadow], palette, [promenade]).stats.wallM).toBeGreaterThan(
    190,
  );
  // A canal is walled with nothing beside it, and sloped by a park.
  const canal = water(rectangle(0, 0, 200, 20), 'canal');
  expect(buildWater({}, [canal], palette).stats.slopeM).toBe(0);
  const park: ContextFeature = {
    kind: 'area',
    class: 'green',
    sub: 'park',
    rings: [rectangle(0, -30, 200, 30)],
  };
  const parked = buildWater({}, [canal, park], palette).stats;
  expect(parked.slopeM).toBeGreaterThan(190);
  expect(parked.wallM).toBeGreaterThan(190);
});
