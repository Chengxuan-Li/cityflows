import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import type { BufferGeometry, Mesh } from 'three';
import type { Vec2 } from '../geo/vec2';
import { mapPalettes } from '../render/style';
import type { City, ContextFeature, Road } from '../schema';
import { createTerrain } from './terrain';
import { pointInPolygon } from '../geo/polyline';
import {
  bankNoise,
  bankProfile,
  buildFarWater,
  buildWater,
  terrainWater,
  waterLevelAt,
} from './water';

/** A terrain grid of `cellM` cells over `width` by `depth` metres, its heights from `height`. */
function grid(width: number, depth: number, height: (x: number, y: number) => number, cellM = 10) {
  const cols = width / cellM + 1,
    rows = depth / cellM + 1;
  const bytes = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      bytes.writeInt16LE(Math.round((height(c * cellM, r * cellM) - 100) * 10), (r * cols + c) * 2);
  return {
    source: 'Test elevations',
    originM: { x: 0, y: 0 },
    cellM,
    cols,
    rows,
    baseM: 100,
    heights: bytes.toString('base64'),
  } satisfies City['terrain'];
}
const stream = (line: Vec2[], sub = 'stream', widthM: number | undefined = 4): ContextFeature => ({
  kind: 'line',
  class: 'waterway',
  sub,
  ...(widthM !== undefined && { widthM }),
  line,
});
const area = (ring: Vec2[], sub?: string): ContextFeature => ({
  kind: 'area',
  class: 'water',
  rings: [[...ring, ring[0]!]],
  ...(sub && { sub }),
});
const positions = (geometry: BufferGeometry) => {
  const p = geometry.getAttribute('position');
  return Array.from({ length: p.count }, (_, i) => ({ x: p.getX(i), y: p.getZ(i), h: p.getY(i) }));
};
const nonIncreasing = (values: readonly number[]) =>
  values.every((v, i) => i === 0 || v <= values[i - 1]! + 1e-9);

describe('water on terrain', () => {
  // Down 5 m in 100 east, tilted 2 m in 100 across, with a 1.5 m hump at x = 100 that the water
  // must not climb.
  const slope = grid(200, 100, (x, y) => 120 - 0.05 * x + 0.02 * y + (x === 100 ? 1.5 : 0));
  const line = [
    { x: 5, y: 50 },
    { x: 80, y: 46 },
    { x: 195, y: 52 },
  ];

  test('a stream runs downhill, never climbing, below both banks, whichever way OSM drew it', () => {
    for (const drawn of [line, [...line].reverse()]) {
      const features = [stream(drawn)];
      const terrain = createTerrain(slope, features);
      const model = terrainWater(features, terrain);
      const [course] = model.courses;
      expect(course!.line[0]!.x).toBe(5);
      expect(nonIncreasing(course!.smooth)).toBe(true);
      expect(nonIncreasing(course!.knots.map((k) => k.y))).toBe(true);
      // The surface, by its station along the stream: no point above any point more than 5 cm
      // upstream of it (a fall's split puts both pools' points on its station).
      const water = buildWater({}, features, mapPalettes.light, [], terrain);
      const stations = positions(water.surface.geometry).map((v) => ({
        s: model.at(0, v).s!,
        h: v.h,
      }));
      expect(stations.length).toBeGreaterThan(100);
      stations.sort((a, b) => a.s - b.s);
      let upstream = Infinity;
      for (let i = 0, j = 0; i < stations.length; i++) {
        while (stations[j]!.s < stations[i]!.s - 0.05)
          upstream = Math.min(upstream, stations[j++]!.h);
        expect(stations[i]!.h).toBeLessThanOrEqual(upstream + 1e-6);
      }
      expect(stations[0]!.h - stations.at(-1)!.h).toBeGreaterThan(5);
      // Every shore point lies at least the water's depth above it.
      const [body] = model.bodies;
      for (const q of body!.outer)
        expect(model.at(0, q).level).toBeLessThanOrEqual(terrain.surfaceAt(q.x, q.y) - 0.3 + 1e-6);
      // The banks start on the ground: every bank vertex on the shore is at the ground's height.
      const top = positions(water.body.geometry)
        .slice(0, water.wallVertices)
        .filter((v) => body!.outer.some((q) => Math.hypot(q.x - v.x, q.y - v.y) < 1e-3));
      expect(top.length).toBeGreaterThan(0);
      for (const v of top) expect(v.h).toBeCloseTo(terrain.surfaceAt(v.x, v.y) - 0.025, 3);
      expect(water.onTerrain).toBe(true);
      expect(water.footprint.geometry.getAttribute('position').count).toBe(0);
    }
  });

  test('a cliff on the course is a fall: a sheet between two pools, foam at its foot', () => {
    const cliff = grid(200, 100, (x) => (x <= 100 ? 120 : 108));
    const features = [stream(line)];
    const terrain = createTerrain(cliff, features);
    const model = terrainWater(features, terrain);
    const steps = model.courses[0]!.falls;
    expect(steps.length).toBeGreaterThanOrEqual(1);
    expect(Math.max(...steps.map((f) => f.top - f.foot))).toBeGreaterThan(5);
    const water = buildWater({}, features, mapPalettes.light, [], terrain);
    expect(water.stats.falls).toBeGreaterThan(0);
    // A vertical sheet: two vertices of the falls at one point of the plan, metres apart in
    // height; and foam on the pool below.
    const falls = water.body.getObjectByName('water falls') as Mesh | undefined;
    const sheet = positions(falls!.geometry);
    const columns = new Map<string, number[]>();
    for (const v of sheet) {
      const key = `${v.x.toFixed(3)},${v.y.toFixed(3)}`;
      columns.set(key, [...(columns.get(key) ?? []), v.h]);
    }
    expect([...columns.values()].some((hs) => Math.max(...hs) - Math.min(...hs) > 5)).toBe(true);
    const alpha = falls!.geometry.getAttribute('color');
    expect(alpha.itemSize).toBe(4);
    expect(sheet.some((v, i) => v.x > 100 && alpha.getW(i) > 0 && alpha.getW(i) < 1)).toBe(true);
    // The current runs downstream (east).
    const flow = water.surface.geometry.getAttribute('flow');
    expect(Array.from({ length: flow.count }, (_, i) => flow.getX(i)).some((x) => x > 0)).toBe(
      true,
    );
    expect(Array.from({ length: flow.count }, (_, i) => flow.getX(i)).every((x) => x >= 0)).toBe(
      true,
    );
  });

  test('a lake on sloping ground is level: one surface, below its lowest shore', () => {
    const ring = [
      { x: 40, y: 20 },
      { x: 160, y: 20 },
      { x: 160, y: 80 },
      { x: 40, y: 80 },
    ];
    const features = [area(ring, 'lake')];
    const terrain = createTerrain(slope, features);
    const water = buildWater({}, features, mapPalettes.light, [], terrain);
    const heights = new Set(positions(water.surface.geometry).map((v) => v.h));
    expect(heights.size).toBe(1);
    const [level] = heights;
    const lowest = Math.min(
      ...[...ring, { x: 160, y: 50 }].map((q) => terrain.surfaceAt(q.x, q.y)),
    );
    expect(level).toBeLessThan(lowest - 0.3 + 1e-3);
    expect(waterLevelAt(water.levels, 100, 50)).toBeCloseTo(level!, 5);
    expect(water.stats.falls).toBe(0);
  });

  test('still water a stream runs through keeps one level; the stream falls into and out of it', () => {
    const pond = [
      { x: 70, y: 30 },
      { x: 130, y: 30 },
      { x: 130, y: 70 },
      { x: 70, y: 70 },
    ];
    const features = [area(pond, 'pond'), stream(line)];
    const terrain = createTerrain(slope, features);
    const model = terrainWater(features, terrain);
    const inside = [
      { x: 75, y: 35 },
      { x: 100, y: 50 },
      { x: 125, y: 65 },
    ].map((p) => model.levelAt(p)!);
    expect(new Set(inside).size).toBe(1);
    const course = model.courses[0]!;
    expect(nonIncreasing(course.smooth)).toBe(true);
    expect(model.levelAt({ x: 20, y: 49 })!).toBeGreaterThanOrEqual(inside[0]!);
    expect(model.levelAt({ x: 180, y: 51 })!).toBeLessThanOrEqual(inside[0]!);
  });
});

describe('flat ground', () => {
  // TASK-488's water to the bit, as terrain water left it, with the grassy banks of 2026-12-18
  // (`bankProfile`: their run by their drop, varying along the shore, and their colours).
  const features: ContextFeature[] = [
    area(
      [
        { x: 0, y: 0 },
        { x: 200, y: 0 },
        { x: 200, y: 40 },
        { x: 0, y: 40 },
      ],
      'river',
    ),
    area(
      [
        { x: 300, y: 0 },
        { x: 340, y: 10 },
        { x: 330, y: 50 },
        { x: 290, y: 30 },
      ],
      'pond',
    ),
    stream(
      [
        { x: 200, y: 20 },
        { x: 260, y: 60 },
        { x: 320, y: 25 },
      ],
      'stream',
      undefined,
    ),
    stream(
      [
        { x: 0, y: 100 },
        { x: 150, y: 120 },
      ],
      'canal',
      undefined,
    ),
  ];
  const roads = {
    'r:1': {
      centerline: [
        { x: 0, y: -8 },
        { x: 200, y: -8 },
      ],
    } as Road,
  };
  const hashOf = (water: ReturnType<typeof buildWater>) => {
    const h = createHash('sha256');
    for (const g of [water.body.geometry, water.footprint.geometry, water.surface.geometry])
      for (const name of Object.keys(g.attributes).sort())
        h.update(name).update(Buffer.from((g.getAttribute(name).array as Float32Array).buffer));
    return h.digest('hex');
  };

  test('water on flat ground is drawn to its golden hash, with or without a flat terrain', () => {
    const flat = buildWater(roads, features, mapPalettes.light);
    expect(hashOf(flat)).toBe('768b27a6ec7facec5bdc838b728a26e329ec58a3a84471ef13b568dde19770ec');
    expect(flat.onTerrain).toBe(false);
    const terrain = createTerrain(undefined, features);
    expect(terrain.patches).toHaveLength(0);
    expect(hashOf(buildWater(roads, features, mapPalettes.light, [], terrain))).toBe(hashOf(flat));
  });
});

describe('grassy banks', () => {
  const even = [0.5, 0.5, 0.5];

  test('a bank runs further for a deeper drop, from its top to the water and on to its foot', () => {
    const runs = [0.3, 0.6, 1, 2, 3, 5, 8].map((drop) => {
      const { rows, run } = bankProfile(10, 10 - drop, 0, even);
      expect(rows[0]).toMatchObject({ u: 0, y: 10 });
      // Down all the way (a cubic that never climbs), meeting the water at the waterline row and
      // reaching 0.6 m under it.
      for (let i = 1; i < rows.length; i++) {
        expect(rows[i]!.u).toBeGreaterThan(rows[i - 1]!.u);
        expect(rows[i]!.y).toBeLessThanOrEqual(rows[i - 1]!.y + 1e-9);
      }
      expect(rows.at(-2)!.y).toBeCloseTo(10 - drop, 9);
      expect(rows.at(-1)!.y).toBeCloseTo(10 - drop - 0.6, 9);
      // Rounded: level at the top on level ground, steepest midway, gentle at the toe.
      const steepest = Math.min(...rows.slice(0, -1).map((r) => r.dy));
      expect(rows[0]!.dy).toBeCloseTo(0, 9);
      expect(rows.at(-2)!.dy).toBeGreaterThan(0.5 * steepest);
      return run;
    });
    for (let i = 1; i < runs.length; i++) expect(runs[i]!).toBeGreaterThanOrEqual(runs[i - 1]!);
    // About 2.5 m out for every metre down, within 1.2 to 14 m.
    expect(runs[3]).toBeCloseTo(2 * 2.5 * (0.7 + 0.65 * 0.5), 9);
    expect(runs[0]).toBe(1.2);
    expect(runs.at(-1)).toBe(14);
  });

  test("a bank's top leaves the land at the ground's own fall, and the room it has caps it", () => {
    const { rows } = bankProfile(10, 7, 0.2, even);
    expect(rows[0]!.dy).toBeCloseTo(-0.2, 9);
    const free = bankProfile(10, 7, 0, even);
    const capped = bankProfile(10, 7, 0, even, 3);
    expect(free.rows.at(-1)!.u).toBeGreaterThan(3);
    expect(capped.rows.at(-1)!.u).toBeCloseTo(3, 9);
    expect(capped.fitted).toBe(true);
  });

  test('the noise varies a bank along the shore, the same on every build', () => {
    const along = Array.from({ length: 50 }, (_, i) => bankNoise({ x: i * 4, y: 17 }, 1));
    expect(Math.max(...along) - Math.min(...along)).toBeGreaterThan(0.25);
    for (let i = 1; i < along.length; i++)
      expect(Math.abs(along[i]! - along[i - 1]!)).toBeLessThan(0.15);
    expect(bankNoise({ x: 31.5, y: -12 }, 2)).toBe(bankNoise({ x: 31.5, y: -12 }, 2));
    expect(bankNoise({ x: 31.5, y: -12 }, 2)).not.toBe(bankNoise({ x: 31.5, y: -12 }, 3));
    const runs = along.map((n) => bankProfile(10, 8, 0, [n, 0.5, 0.5]).run);
    expect(Math.max(...runs) / Math.min(...runs)).toBeGreaterThan(1.2);
  });

  test('deep banks in a narrow channel round an island stop short of the far bank and of the island', () => {
    // A lake 200 by 40 m round an island 160 by 12 m, so each channel is 14 m wide, on ground
    // rising 10 m to the east: the drop to its one level reaches 10 m, which would want 25 m.
    const ring = (x0: number, y0: number, x1: number, y1: number) => [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ];
    const island = ring(20, 14, 180, 26);
    const inner = [...ring(20.01, 14.01, 179.99, 25.99), { x: 20.01, y: 14.01 }];
    const lake: ContextFeature = {
      kind: 'area',
      class: 'water',
      sub: 'lake',
      rings: [
        [...ring(0, 0, 200, 40), { x: 0, y: 0 }],
        [...island, island[0]!],
      ],
    };
    const features = [lake];
    const terrain = createTerrain(
      grid(200, 40, (x) => 120 + 0.05 * x),
      features,
    );
    const build = () => buildWater({}, features, mapPalettes.light, [], terrain);
    const water = build();
    const banks = positions(water.body.geometry).slice(0, water.wallVertices);
    expect(water.stats.shortened).toBeGreaterThan(0);
    for (const v of banks) {
      // Nothing on the island but its edge, and in each channel the banks keep to their 30 %,
      // leaving the water between them.
      expect(pointInPolygon(v, inner), JSON.stringify(v)).toBe(false);
      if (v.x > 30 && v.x < 170) {
        const y = v.y < 20 ? v.y : 40 - v.y;
        expect(y < 14 * 0.3 + 1e-6 || y > 14 * 0.7 - 1e-6, JSON.stringify(v)).toBe(true);
      }
    }
    // Wider where the drop is deeper, until the channel caps it: the outer bank's reach at the
    // east end against its west end.
    const reach = (x0: number, x1: number) =>
      Math.max(...banks.filter((v) => v.x > x0 && v.x < x1 && v.y < 7).map((v) => v.y));
    expect(reach(140, 170)).toBeGreaterThan(14 * 0.3 - 0.5);
    expect(reach(30, 60)).toBeLessThan(reach(140, 170) + 1e-6);
    // The same bytes on a second build.
    const again = build();
    expect(Buffer.from(again.body.geometry.getAttribute('position').array as Float32Array)).toEqual(
      Buffer.from(water.body.geometry.getAttribute('position').array as Float32Array),
    );
    expect(Buffer.from(again.body.geometry.getAttribute('color').array as Float32Array)).toEqual(
      Buffer.from(water.body.geometry.getAttribute('color').array as Float32Array),
    );
  });
});

describe('water round the camera (TASK-523)', () => {
  // A river 2 km long and 40 m wide, x east, y south; its ring closed as OSM's are.
  const river = [
    { x: -1000, y: -20 },
    { x: 1000, y: -20 },
    { x: 1000, y: 20 },
    { x: -1000, y: 20 },
    { x: -1000, y: -20 },
  ];
  const features = [{ kind: 'area', class: 'water', rings: [river] }] as ContextFeature[];
  const box = { minX: -500, minY: -500, maxX: 500, maxY: 500 };

  test('cuts the whole outline to the focus, keeping its level and leaving the cut open', () => {
    const whole = buildWater({}, features, mapPalettes.light);
    const cut = buildWater({}, features, mapPalettes.light, [], undefined, { features, box });
    // The level of the whole river, not of the piece in the box.
    expect(cut.levels.map((l) => l.y)).toEqual(whole.levels.map((l) => l.y));
    expect(cut.levels[0]!.minX).toBeCloseTo(-500);
    // Banks along its two long sides only: none across the river at the box's edges.
    const banks = cut.stats.wallM + cut.stats.slopeM;
    expect(banks).toBeGreaterThan(1900);
    expect(banks).toBeLessThan(2050);
  });

  test('lays the far water at the same level, cut away inside the focus on the GPU', () => {
    const cut = buildWater({}, features, mapPalettes.light, [], undefined, { features, box });
    const far = buildFarWater(features, mapPalettes.light);
    expect(far.empty).toBe(false);
    expect(far.levels.map((l) => l.y)).toEqual(cut.levels.map((l) => l.y));
    // Four drop faces of two triangles, and the surface's two triangles in the body.
    const position = far.body.geometry.getAttribute('position');
    expect(far.wallVertices).toBe(4 * 6);
    expect(position.count).toBe(4 * 6 + 2 * 3);
    expect(far.surface.geometry.getAttribute('position').count).toBe(2 * 3);
  });
});
