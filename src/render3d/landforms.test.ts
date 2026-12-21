import { expect, test } from 'vitest';
import { Matrix4, Vector3 } from 'three';
import { boulderSize, cliffBackM, type LandformPoint } from '../render/landforms';
import { mapPalettes } from '../render/style';
import type { City, ContextFeature } from '../schema';
import { boulders, buildLandforms, stepM, sunkShare } from './landforms';
import { createTerrain } from './terrain';

/** A 200 m square of terrain at 10 m: a plateau 15 m up north of y = 100, falling to 0 by y = 110,
 * a 15 m cliff the grid smoothed over one cell. */
function stepGrid(): NonNullable<City['terrain']> {
  const cols = 21,
    rows = 21;
  const bytes = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) bytes.writeInt16LE(r <= 10 ? 150 : 0, (r * cols + c) * 2);
  return {
    source: 'Test elevations',
    originM: { x: 0, y: 0 },
    cellM: 10,
    cols,
    rows,
    baseM: 100,
    heights: bytes.toString('base64'),
  };
}
const line = (y: number, heightM?: number): ContextFeature => ({
  kind: 'line',
  class: 'landform',
  sub: 'cliff',
  line: [
    { x: 30, y },
    { x: 100, y: y + 1 },
    { x: 170, y },
  ],
  ...(heightM !== undefined && { heightM }),
});
const rock = (x: number, y: number, extra: Partial<LandformPoint> = {}): LandformPoint => ({
  kind: 'point',
  class: 'landform',
  sub: 'rock',
  pos: { x, y },
  ...extra,
});
const vertices = (features: ContextFeature[], grid?: City['terrain']) => {
  const built = buildLandforms(features, createTerrain(grid), mapPalettes.light)!;
  const position = built.faces!.geometry.getAttribute('position');
  return Array.from({ length: position.count }, (_, i) => ({
    x: position.getX(i),
    h: position.getY(i),
    y: position.getZ(i),
  }));
};

test('on terrain the face takes the drop the grid smoothed: never deep under the ground, its top the plateau', () => {
  const grid = stepGrid();
  const terrain = createTerrain(grid);
  const points = vertices([line(102, 15)], grid);
  expect(points.length).toBeGreaterThan(500);
  for (const p of points) expect(p.h).toBeGreaterThan(terrain.groundAt(p.x, p.y) - 0.35);
  // Away from the tapered ends the top is the plateau's edge, within the rock's jitter.
  const middle = points.filter((p) => p.x > 60 && p.x < 140);
  const top = Math.max(...middle.map((p) => p.h));
  expect(Math.abs(top - 115)).toBeLessThan(0.5);
  // The face reaches down to the ground in front.
  const low = Math.min(...middle.filter((p) => p.y > 103 && p.y < 106).map((p) => p.h));
  expect(low).toBeLessThan(terrain.groundAt(100, 104));
});

test('on flat ground a cliff is a rock step of its height up to 2.5 m; its ends sink to the ground', () => {
  for (const [heightM, step] of [
    [15, stepM],
    [1.5, 1.5],
    [undefined, stepM],
  ] as const) {
    const points = vertices([line(50, heightM)]);
    const top = Math.max(...points.map((p) => p.h));
    expect(Math.abs(top - (step + 0.1))).toBeLessThan(0.26);
    for (const p of points) expect(p.h).toBeGreaterThan(-0.35);
    const ends = points.filter((p) => p.x < 30.5 || p.x > 169.5);
    expect(ends.length).toBeGreaterThan(0);
    for (const p of ends) expect(p.h).toBeLessThan(0.05);
    // The lid reaches no further back than the trees are kept off (render/vegetation.ts).
    for (const p of points) expect(p.y).toBeGreaterThan(50 - cliffBackM - 0.1);
  }
});

test('a cliff mapped the wrong way round faces down the terrain all the same', () => {
  const grid = stepGrid();
  const mapped = line(102, 15) as Extract<ContextFeature, { kind: 'line' }>;
  const points = vertices([{ ...mapped, line: [...mapped.line].reverse() }], grid);
  const middle = points.filter((p) => p.x > 60 && p.x < 140);
  expect(Math.abs(Math.max(...middle.map((p) => p.h)) - 115)).toBeLessThan(0.5);
});

test('the scree: one tone, short of folding in a tight pit, under the roads, cut by a building', () => {
  // A pit 6 m across, its low side inside: a 15 m cliff's scree (7.5 m) would cross the middle.
  const ring = Array.from({ length: 13 }, (_, i) => ({
    x: 50 + 6 * Math.cos((i % 12) * (Math.PI / 6)),
    y: 50 + 6 * Math.sin((i % 12) * (Math.PI / 6)),
  }));
  const pit: ContextFeature = {
    kind: 'line',
    class: 'landform',
    sub: 'cliff',
    line: ring,
    heightM: 15,
  };
  const built = buildLandforms([pit], createTerrain(), mapPalettes.light)!;
  const scree = built.scree!.geometry;
  const position = scree.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    expect(Math.hypot(position.getX(i) - 50, position.getZ(i) - 50)).toBeGreaterThan(0.3);
    expect(position.getY(i)).toBeCloseTo(-0.008, 6);
  }
  const colour = scree.getAttribute('color');
  for (let i = 1; i < colour.count; i++) expect(colour.getX(i)).toBe(colour.getX(0));
  expect(built.scree!.material).toMatchObject({ polygonOffset: true });
  // A building over the cliff's middle: no face, lid or scree in it.
  const grid = stepGrid();
  const building: ContextFeature = {
    kind: 'area',
    class: 'building',
    rings: [
      [
        { x: 90, y: 90 },
        { x: 110, y: 90 },
        { x: 110, y: 115 },
        { x: 90, y: 115 },
      ],
    ],
  };
  const cut = buildLandforms([line(102, 15)], createTerrain(grid, [building]), mapPalettes.light)!;
  for (const mesh of [cut.faces!, cut.scree!]) {
    const p = mesh.geometry.getAttribute('position');
    for (let i = 0; i < p.count; i += 3) {
      const x = (p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3,
        y = (p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3;
      expect(x > 91 && x < 109 && y > 91 && y < 114).toBe(false);
    }
  }
});

test('a boulder a rock or stone, 3 to 5 for a wide outcrop, each sunk a quarter of its height', () => {
  const ground = () => 7;
  const one = boulders(rock(10, 10), ground);
  expect(one).toHaveLength(1);
  expect(one[0]).toMatchObject({ widthM: 4, heightM: 3, base: 7 - 3 * sunkShare });
  const stone = boulders({ ...rock(20, 10), sub: 'stone' }, ground);
  expect(stone[0]).toMatchObject({ heightM: 1.2 });
  // A tagged height is kept within 0.3 to 15 m, the width with it.
  expect(boulderSize(rock(30, 10, { heightM: 150 }))).toEqual({ heightM: 15, widthM: 20 });
  expect(boulderSize(rock(30, 20, { heightM: 0.05 })).heightM).toBe(0.3);
  for (let i = 0; i < 20; i++) {
    const outcrop = boulders(rock(40 + i * 31, 10, { crownM: 20, heightM: 6 }), ground);
    expect(outcrop.length).toBeGreaterThanOrEqual(3);
    expect(outcrop.length).toBeLessThanOrEqual(5);
    expect(outcrop[0]!.widthM).toBe(Math.max(...outcrop.map((b) => b.widthM)));
    for (const b of outcrop) {
      expect(b.base).toBeCloseTo(7 - b.heightM * sunkShare, 6);
      expect(Math.hypot(b.x - (40 + i * 31), b.y - 10) + b.widthM / 2).toBeLessThanOrEqual(10.001);
    }
  }
  // The meshes hold every boulder once, standing at its base.
  const features = [rock(10, 10), rock(30, 10, { crownM: 20 }), { ...rock(50, 10), sub: 'stone' }];
  const built = buildLandforms(features, createTerrain(), mapPalettes.light)!;
  expect(built.faces).toBeUndefined();
  const count = built.boulders.reduce((n, mesh) => n + mesh.count, 0);
  expect(count).toBe(built.counts.boulders);
  expect(count).toBeGreaterThanOrEqual(5);
  const m = new Matrix4(),
    at = new Vector3();
  for (const mesh of built.boulders)
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m);
      at.setFromMatrixPosition(m);
      expect(at.y).toBeLessThan(0);
    }
});

test('the same landforms build the same rock; a place without any builds nothing', () => {
  const grid = stepGrid();
  const features = [line(102), rock(60, 60, { crownM: 12 })];
  const a = buildLandforms(features, createTerrain(grid), mapPalettes.light)!;
  const b = buildLandforms(features, createTerrain(grid), mapPalettes.light)!;
  expect(Array.from(a.faces!.geometry.getAttribute('position').array)).toEqual(
    Array.from(b.faces!.geometry.getAttribute('position').array),
  );
  expect(a.boulders.map((m) => Array.from(m.instanceMatrix.array))).toEqual(
    b.boulders.map((m) => Array.from(m.instanceMatrix.array)),
  );
  expect(
    buildLandforms(
      [{ kind: 'point', class: 'landform', sub: 'peak', pos: { x: 0, y: 0 } }],
      createTerrain(grid),
      mapPalettes.light,
    ),
  ).toBeUndefined();
  // Another palette recolours the rock in place.
  const before = a.faces!.geometry.getAttribute('color').getX(0);
  a.setPalette(mapPalettes.dark);
  expect(a.faces!.geometry.getAttribute('color').getX(0)).toBeLessThan(before);
});
