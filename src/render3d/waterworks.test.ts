import { describe, expect, test } from 'vitest';
import type { BufferGeometry, Mesh } from 'three';
import type { Vec2 } from '../geo/vec2';
import { mapPalettes } from '../render/style';
import type { City, ContextFeature } from '../schema';
import { createHash } from 'node:crypto';
import { worksSize } from './waterworks';
import { createTerrain } from './terrain';
import { buildWater, terrainWater, waterLevelAt } from './water';
import { leastDrop, barriersOf, signedDistance, worksBuildings } from './water-barriers';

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
    expect(Math.min(...crest.map((v) => v.h))).toBeCloseTo(level - worksSize.BED_M, 5);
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
    expect(Math.min(...slab)).toBeCloseTo(level - worksSize.BED_M, 5);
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

/** A terrain grid of `cellM` cells over `width` by `depth` metres (water.test.ts's). */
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
const stream = (widthM = 8): ContextFeature => ({
  kind: 'line',
  class: 'waterway',
  sub: 'stream',
  widthM,
  line: [
    { x: 5, y: 50 },
    { x: 195, y: 50 },
  ],
});
const nonIncreasing = (values: readonly number[]) =>
  values.every((v, i) => i === 0 || v <= values[i - 1]! + 1e-9);
/** Down 4 m from x = 100 to x = 140 (the DEM's water surface smeared below a weir), a valley across. */
const ramp = grid(200, 100, (x, y) => {
  const fall = Math.min(4, Math.max(0, (x - 100) / 10));
  return 124 - fall + Math.abs(y - 50) * 0.05;
});

describe('the level step at a barrier on terrain', () => {
  test('a weir at the top of a smeared step: one fall at its line, the water flat above it', () => {
    const features = [
      stream(),
      line('weir', [
        { x: 100, y: 44 },
        { x: 100, y: 56 },
      ]),
    ];
    const terrain = createTerrain(ramp, features);
    const model = terrainWater(features, terrain);
    const course = model.courses[0]!;
    expect(course.falls).toHaveLength(1);
    const [fall] = course.falls;
    expect(fall!.barrier?.barrier.kind).toBe('weir');
    expect(Math.abs(fall!.s - 95)).toBeLessThan(0.01);
    expect(fall!.top - fall!.foot).toBeGreaterThan(3.5);
    const above = [60, 70, 80, 90, 99].map((x) => model.levelAt({ x, y: 50 })!);
    expect(Math.max(...above) - Math.min(...above)).toBeLessThan(0.01);
    expect(model.levelAt({ x: 101, y: 50 })!).toBeLessThan(above[0]! - 3.5);
    // A sheet of falling water at the weir's line, white foam below it.
    const water = buildWater({}, features, mapPalettes.light, [], terrain);
    const falls = positions(part(water, 'water falls')!.geometry);
    expect(falls.some((v) => Math.abs(v.x - 100) < 0.01 && v.h > above[0]! - 0.01)).toBe(true);
    // The crest 4 cm over the upper water, from below the lower.
    const crest = positions(part(water, 'works concrete')!.geometry).map((v) => v.h);
    expect(Math.max(...crest)).toBeCloseTo(fall!.top + 0.04, 2);
    expect(Math.min(...crest)).toBeCloseTo(fall!.foot - worksSize.BED_M, 2);
  });

  test('a weir where the ground shows no step drops by its height, the water staying low', () => {
    const slope = grid(200, 100, (x, y) => 124 - 0.005 * x + Math.abs(y - 50) * 0.05);
    const features = [
      stream(),
      line(
        'weir',
        [
          { x: 100, y: 44 },
          { x: 100, y: 56 },
        ],
        { heightM: 1 },
      ),
    ];
    const terrain = createTerrain(slope, features);
    const model = terrainWater(features, terrain);
    const course = model.courses[0]!;
    expect(nonIncreasing(course.smooth)).toBe(true);
    const [fall] = course.falls;
    // Its height, no more than the stream is deep.
    expect(fall!.top - fall!.foot).toBeGreaterThanOrEqual(
      Math.min(1, model.bodies[0]!.depthM) - 1e-6,
    );
    for (const q of model.bodies[0]!.outer)
      expect(model.at(0, q).level).toBeLessThanOrEqual(terrain.surfaceAt(q.x, q.y) - 0.3 + 1e-6);
    // An untagged weir: 0.4 m.
    const plain = [
      stream(),
      line('weir', [
        { x: 100, y: 44 },
        { x: 100, y: 56 },
      ]),
    ];
    const [low] = terrainWater(plain, createTerrain(slope, plain)).courses[0]!.falls;
    expect(low!.top - low!.foot).toBeGreaterThanOrEqual(0.4 - 1e-6);
  });

  test('a skewed weir splits the water along its line, not across the course', () => {
    const weir = [
      { x: 90, y: 40 },
      { x: 110, y: 60 },
    ];
    const features = [stream(16), line('weir', weir, { heightM: 2 })];
    const terrain = createTerrain(ramp, features);
    const model = terrainWater(features, terrain);
    const [fall] = model.courses[0]!.falls;
    expect(fall!.top - fall!.foot).toBeGreaterThan(2);
    // Points a metre either side of the line, along all of it.
    for (let t = 0.3; t <= 0.7; t += 0.1) {
      const p = { x: 90 + 20 * t, y: 40 + 20 * t };
      const n = { x: Math.SQRT1_2, y: -Math.SQRT1_2 };
      const [below, above] = [1, -1].map((k) =>
        model.levelAt({ x: p.x + n.x * k, y: p.y + n.y * k })!,
      );
      expect(above).toBeGreaterThanOrEqual(fall!.top - 1e-6);
      expect(below).toBeLessThanOrEqual(fall!.foot + 1e-6);
    }
    // The drawn surface: every vertex near the line takes its side's level.
    const water = buildWater({}, features, mapPalettes.light, [], terrain);
    for (const v of positions(water.surface.geometry)) {
      const d = signedDistance(weir, v);
      if (d === undefined || Math.abs(d) < 0.01 || Math.abs(d) > 5) continue;
      // The line's left (positive) side faces east, downstream.
      if (d > 0) expect(v.h).toBeLessThanOrEqual(fall!.foot + 1e-3);
      else expect(v.h).toBeGreaterThanOrEqual(fall!.top - 1e-3);
    }
  });

  test('a lock gate steps the water as the ground does, with no falling water or foam', () => {
    const features = [
      stream(),
      line('lock_gate', [
        { x: 100, y: 44 },
        { x: 100, y: 56 },
      ]),
    ];
    const terrain = createTerrain(ramp, features);
    const model = terrainWater(features, terrain);
    const [fall] = model.courses[0]!.falls;
    expect(fall!.barrier?.barrier.kind).toBe('lock_gate');
    expect(fall!.top - fall!.foot).toBeGreaterThan(3.5);
    const water = buildWater({}, features, mapPalettes.light, [], terrain);
    const falls = part(water, 'water falls');
    const near = falls ? positions(falls.geometry).filter((v) => v.x > 99 && v.x < 108) : [];
    expect(near).toEqual([]);
    // The gate stands above both pools.
    const gate = positions(part(water, 'works gates')!.geometry).map((v) => v.h);
    expect(Math.max(...gate)).toBeGreaterThan(fall!.top);
    expect(Math.min(...gate)).toBeCloseTo(fall!.foot - worksSize.BED_M, 2);
  });

  test('a dam across a stream cuts it in two bodies on one course, with no white water', () => {
    const features = [
      stream(),
      line(
        'dam',
        [
          { x: 100, y: 30 },
          { x: 100, y: 70 },
        ],
        { heightM: 2 },
      ),
    ];
    const terrain = createTerrain(ramp, features);
    const model = terrainWater(features, terrain);
    expect(model.bodies).toHaveLength(2);
    expect(model.courses).toHaveLength(1);
    const water = buildWater({}, features, mapPalettes.light, [], terrain);
    expect(part(water, 'water falls')).toBeUndefined();
    expect(part(water, 'works crests')).toBeDefined();
  });
});

test('the buildings of a weir take the works look; houses and places without works keep theirs', () => {
  const house = (sub: string | undefined, x: number): ContextFeature => ({
    kind: 'area',
    class: 'building',
    sub,
    rings: [
      [
        { x, y: 0 },
        { x: x + 6, y: 0 },
        { x: x + 6, y: 6 },
        { x, y: 6 },
      ],
    ],
  });
  const weir = line('weir', [
    { x: 0, y: -20 },
    { x: 0, y: -4 },
  ]);
  const near = [
    house('service', 2),
    house(undefined, -8),
    house('apartments', 3),
    house('service', 30),
  ];
  const subs = worksBuildings([weir, ...near]).flatMap((f) =>
    f.class === 'building' ? [f.sub] : [],
  );
  expect(subs).toEqual(['industrial', 'industrial', 'apartments', 'service']);
  const plain = [house('service', 2)];
  expect(worksBuildings(plain)).toBe(plain);
});

describe('the review of 2026-12-21', () => {
  /** A gentle river 1 km long, 20 m wide (2 m deep), falling 1 m. */
  const gentle = (() => {
    const cellM = 10,
      cols = 101,
      rows = 11;
    const bytes = Buffer.alloc(cols * rows * 2);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++)
        bytes.writeInt16LE(
          Math.round((24 - 0.001 * c * cellM + Math.abs(r * cellM - 50) * 0.05) * 10),
          (r * cols + c) * 2,
        );
    return {
      source: 'Test elevations',
      originM: { x: 0, y: 0 },
      cellM,
      cols,
      rows,
      baseM: 100,
      heights: bytes.toString('base64'),
    } satisfies City['terrain'];
  })();
  const river: ContextFeature = {
    kind: 'line',
    class: 'waterway',
    sub: 'river',
    widthM: 20,
    line: [
      { x: 5, y: 50 },
      { x: 995, y: 50 },
    ],
  };
  const weirAt = (x: number, heightM = 5) =>
    line(
      'weir',
      [
        { x, y: 35 },
        { x, y: 65 },
      ],
      { heightM },
    );

  test('five tall weirs in a row lower the far end by no more than their capped drops', () => {
    const level = (features: ContextFeature[]) =>
      terrainWater(features, createTerrain(gentle, features)).levelAt({ x: 980, y: 50 })!;
    const free = level([river]);
    const weirs = [150, 300, 450, 600, 750].map((x) => weirAt(x));
    const caps = barriersOf(weirs).map(leastDrop);
    expect(caps).toEqual([2, 2, 2, 2, 2]);
    const model = terrainWater([river, ...weirs], createTerrain(gentle, [river, ...weirs]));
    for (const fall of model.courses[0]!.falls) expect(fall.top - fall.foot).toBeLessThan(2.5);
    const far = model.levelAt({ x: 980, y: 50 })!;
    expect(far).toBeLessThanOrEqual(free + 1e-6);
    expect(free - far).toBeLessThanOrEqual(caps.reduce((a, b) => a + b, 0) + 0.05);
  });

  test('a beaver dam steps no water; a closed weir way makes no fall', () => {
    const beaver = line(
      'dam',
      [
        { x: 500, y: 35 },
        { x: 500, y: 65 },
      ],
      { sub: 'wood', heightM: 3 },
    );
    expect(leastDrop(barriersOf([beaver])[0]!)).toBe(0);
    const ring = line('weir', [
      { x: 400, y: 45 },
      { x: 420, y: 45 },
      { x: 420, y: 55 },
      { x: 400, y: 55 },
      { x: 400, y: 45 },
    ]);
    expect(barriersOf([ring])).toEqual([]);
    const features = [river, beaver, ring];
    const terrain = createTerrain(gentle, features);
    const free = terrainWater([river], createTerrain(gentle, [river]));
    const model = terrainWater(features, terrain);
    expect(model.courses[0]!.falls).toEqual(free.courses[0]!.falls);
    // Both drawn: the ridge low over the water, the outline at its level.
    const water = buildWater({}, features, mapPalettes.light, [], terrain);
    const tops = positions(part(water, 'works concrete')!.geometry).map((v) => v.h);
    expect(Math.max(...tops)).toBeLessThanOrEqual(model.levelAt({ x: 500, y: 50 })! + 0.6 + 1e-6);
  });

  test('a tagged width over 6 m is the span, not the crest: the default thickness is drawn', () => {
    const wide = [
      river,
      line(
        'weir',
        [
          { x: 500, y: 35 },
          { x: 500, y: 65 },
        ],
        { widthM: 30 },
      ),
    ];
    const water = buildWater({}, wide, mapPalettes.light);
    const xs = positions(part(water, 'works concrete')!.geometry).map((v) => v.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(3);
  });

  test('weir pieces that meet leave no pier', () => {
    const pieces = [
      line('weir', [
        { x: 500, y: 35 },
        { x: 500, y: 50 },
      ]),
      line('weir', [
        { x: 500, y: 50.2 },
        { x: 500, y: 65 },
      ]),
    ];
    const water = buildWater({}, [river, ...pieces], mapPalettes.light);
    expect(water.body.getObjectByName('waterworks')).toBeDefined();
    const tops = positions(part(water, 'works concrete')!.geometry).map((v) => v.h);
    // A pier would stand a metre over the bank.
    expect(Math.max(...tops)).toBeLessThan(0.5);
  });

  test('the works look leaves houses, big blocks, sheds and beaver dams alone', () => {
    const building = (sub: string | undefined, x: number, size: number): ContextFeature => ({
      kind: 'area',
      class: 'building',
      sub,
      rings: [
        [
          { x, y: 0 },
          { x: x + size, y: 0 },
          { x: x + size, y: size },
          { x, y: size },
        ],
      ],
    });
    const weir = line('weir', [
      { x: 0, y: -30 },
      { x: 0, y: -4 },
    ]);
    const near = [
      building('yes', 2, 6),
      building('house', 2, 6),
      building('residential', -8, 6),
      building('yes', -30, 50),
      building('service', 1, 3),
    ];
    const subs = (features: ContextFeature[]) =>
      worksBuildings(features).flatMap((f) => (f.class === 'building' ? [f.sub] : []));
    expect(subs([weir, ...near])).toEqual(['industrial', 'house', 'residential', 'yes', 'service']);
    const beaver = line('dam', weir.kind === 'line' ? weir.line : [], { sub: 'wood' });
    expect(subs([beaver, building('yes', 2, 6)])).toEqual(['yes']);
    // Once per list.
    const list = [weir, ...near];
    expect(worksBuildings(list)).toBe(worksBuildings(list));
  });

  test('terrain water without barriers is drawn as before the waterworks, to the bit', () => {
    // The hash of the same water from water.ts at 37cc93ed (the base, before any waterworks code).
    const cellM = 10,
      cols = 41,
      rows = 21;
    const bytes = Buffer.alloc(cols * rows * 2);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const x = c * cellM,
          y = r * cellM;
        const h = 130 - 0.02 * x + Math.abs(y - 100) * 0.04 + Math.sin(x / 37) * 0.6;
        bytes.writeInt16LE(Math.round((h - 100) * 10), (r * cols + c) * 2);
      }
    const grid = {
      source: 'Test',
      originM: { x: 0, y: 0 },
      cellM,
      cols,
      rows,
      baseM: 100,
      heights: bytes.toString('base64'),
    };
    const ring = (pts: number[][]) => pts.map(([x, y]) => ({ x: x!, y: y! }));
    const features: ContextFeature[] = [
      {
        kind: 'area',
        class: 'water',
        sub: 'river',
        rings: [
          ring([
            [0, 80],
            [400, 85],
            [400, 115],
            [0, 120],
          ]),
        ],
      },
      {
        kind: 'area',
        class: 'water',
        sub: 'pond',
        rings: [
          ring([
            [250, 20],
            [300, 25],
            [290, 60],
            [240, 50],
          ]),
        ],
      },
      {
        kind: 'line',
        class: 'waterway',
        sub: 'river',
        line: ring([
          [0, 100],
          [400, 100],
        ]),
      },
      {
        kind: 'line',
        class: 'waterway',
        sub: 'stream',
        widthM: 4,
        line: ring([
          [100, 190],
          [150, 150],
          [200, 115],
        ]),
      },
      {
        kind: 'line',
        class: 'waterway',
        sub: 'canal',
        line: ring([
          [20, 20],
          [380, 40],
        ]),
      },
    ];
    const terrain = createTerrain(grid, features);
    const water = buildWater({}, features, mapPalettes.light, [], terrain);
    const h = createHash('sha256');
    const meshes: Mesh<BufferGeometry>[] = [water.footprint];
    for (const root of [water.body, water.surface])
      root.traverse((o) => {
        if ((o as Mesh).isMesh) meshes.push(o as Mesh<BufferGeometry>);
      });
    for (const m of meshes)
      for (const name of Object.keys(m.geometry.attributes).sort())
        h.update(m.name + name).update(
          Buffer.from((m.geometry.getAttribute(name).array as Float32Array).buffer),
        );
    expect(water.body.getObjectByName('waterworks')).toBeUndefined();
    expect(h.digest('hex')).toBe(
      '2820544bbd6c5d6de91bb71764e93816dec6a48dc6098b7cbed46b9a2703b7b9',
    );
  });
});

test('a weir tints the water dark above it and pale below it, fading back within 18 m', () => {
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
  const tint = part(water, 'works tint')!;
  expect(tint.material).toMatchObject({ transparent: true, depthWrite: false });
  const spots = positions(tint.geometry);
  const colour = tint.geometry.getAttribute('color');
  expect(spots.every((v) => Math.abs(v.h - level - 0.1) < 1e-5)).toBe(true);
  expect(Math.min(...spots.map((v) => v.x))).toBeGreaterThan(100 - 2.05 - 18 - 1e-4);
  expect(Math.max(...spots.map((v) => v.x))).toBeLessThan(100 + 18.05 + 1e-4);
  // Above the line darker than below, and none at the bands' outer edges.
  const lightness = (i: number) => colour.getX(i) + colour.getY(i) + colour.getZ(i);
  const above = spots.flatMap((v, i) => (v.x < 99 ? [lightness(i)] : []));
  const below = spots.flatMap((v, i) => (v.x > 101 ? [lightness(i)] : []));
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  expect(mean(above)).toBeLessThan(mean(below));
  spots.forEach((v, i) => {
    if (v.x > 118.5 || v.x < 100 - 20.5) expect(colour.getW(i)).toBeCloseTo(0, 5);
  });
});

test('the submerged parts of a weir are kept to show through the water, each with its level', () => {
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
  const under = part(water, 'works submerged')!;
  const levels = under.geometry.getAttribute('level');
  const spots = positions(under.geometry);
  expect(spots.length).toBeGreaterThan(0);
  for (let i = 0; i < levels.count; i++) expect(levels.getX(i)).toBeCloseTo(level, 5);
  expect(Math.min(...spots.map((v) => v.h))).toBeCloseTo(level - worksSize.BED_M, 5);
  expect(under.material).toMatchObject({ transparent: true, depthWrite: false });
});
