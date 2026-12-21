import { expect, test } from 'vitest';
import type { ContextFeature } from '../schema';
import {
  CustomBlending,
  MeshLambertMaterial,
  OneFactor,
  OneMinusSrcAlphaFactor,
  SrcAlphaFactor,
  type BufferGeometry,
} from 'three';
import { blendBands, buildContext, buildTerrainGround } from './context';
import { coverEdges, edgeBand, edgeSide } from './cover-edges';
import { createTerrain, groundMesh } from './terrain';

const square = (x: number, y: number, s: number) => [
  { x, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s },
  { x, y },
];
const area = (cls: 'green' | 'landuse' | 'water', sub: string | undefined, x: number) =>
  ({ kind: 'area', class: cls, sub, rings: [square(x, 0, 100)] }) as ContextFeature;

/** The band's points: their x, and the largest `coverEdge`. */
function band(features: ContextFeature[], which: number) {
  const geometry = coverEdges(features).bandsOf(features[which]!);
  if (!geometry) return undefined;
  const p = geometry.getAttribute('position'),
    e = geometry.getAttribute('coverEdge');
  const xs: number[] = [],
    edges: number[] = [];
  for (let i = 0; i < p.count; i++) {
    xs.push(p.getX(i));
    edges.push(e.getX(i));
    expect(p.getY(i)).toBe(0);
  }
  // Every triangle faces up.
  for (let i = 0; i < p.count; i += 3) {
    const [ax, az, bx, bz, cx, cz] = [0, 1, 2].flatMap((k) => [p.getX(i + k), p.getZ(i + k)]);
    expect((bz! - az!) * (cx! - ax!) - (bx! - ax!) * (cz! - az!)).toBeGreaterThanOrEqual(0);
  }
  return { xs, edges };
}

test('edges: soft between rural and woodland, mown at a lawn, crisp at built land and water', () => {
  expect(edgeBand('rural', 'rural')).toEqual({ widthM: 8, kind: 1 });
  expect(edgeBand('woodland', 'rural').kind).toBe(1);
  expect(edgeBand('rural', 'open').kind).toBe(1);
  expect(edgeBand('managed', 'rural')).toEqual({ widthM: 0.8, kind: 3 });
  expect(edgeBand('rural', 'managed').kind).toBe(3);
  for (const crisp of ['built', 'bare', 'water'] as const) {
    expect(edgeBand('rural', crisp).kind).toBe(0);
    expect(edgeBand(crisp, 'rural').kind).toBe(0);
  }
  expect(edgeBand('open', 'rural').kind).toBe(0);
});

test('edges by nature: bare ground blends into bare ground, built land and water never blend', () => {
  expect(edgeBand('bare', 'bare')).toEqual({ widthM: 3, kind: 1 });
  for (const other of ['rural', 'woodland', 'managed', 'track', 'open', 'built', 'water'] as const)
    expect(edgeBand('bare', other).kind).toBe(0);
  for (const own of ['built', 'water'] as const) expect(edgeBand(own, own).kind).toBe(0);
  expect(edgeBand('track', 'rural')).toEqual({ widthM: 0.6, kind: 1 });
  expect(edgeBand('woodland', 'open')).toEqual({ widthM: 6, kind: 1 });
});

test('edges by the drawn ground: residential land is open ground, plain grass is soft at fields', () => {
  // Residential land draws as the open ground between areas does; hard land use, parking and
  // paths draw as paving and stay crisp.
  expect(edgeSide(area('landuse', 'residential', 0))).toBe('open');
  for (const sub of ['commercial', 'retail', 'industrial', 'railway', 'construction', 'path'])
    expect(edgeSide(area('landuse', sub, 0))).toBe('built');
  expect(edgeSide({ ...area('landuse', undefined, 0), class: 'parking' } as ContextFeature)).toBe(
    'built',
  );
  expect(edgeSide(area('green', 'grass', 0))).toBe('grass');
  expect(edgeSide(area('green', undefined, 0))).toBe('grass');
  expect(edgeSide(area('green', 'park', 0))).toBe('managed');
  expect(edgeBand('rural', 'open')).toEqual({ widthM: 8, kind: 1 });
  // Plain grass meets fields and woods softly, lawns and the open ground mown.
  expect(edgeBand('grass', 'rural')).toEqual({ widthM: 8, kind: 1 });
  expect(edgeBand('rural', 'grass')).toEqual({ widthM: 8, kind: 1 });
  expect(edgeBand('grass', 'woodland')).toEqual({ widthM: 6, kind: 1 });
  expect(edgeBand('grass', 'open')).toEqual({ widthM: 0.8, kind: 3 });
  expect(edgeBand('managed', 'grass')).toEqual({ widthM: 0.8, kind: 3 });
  expect(edgeBand('grass', 'built').kind).toBe(0);
  expect(edgeBand('bare', 'grass').kind).toBe(0);
});

test('a meadow bands over the residential land around it, not over a car park', () => {
  const meadow = area('landuse', 'meadow', 100);
  const residential = { ...area('landuse', 'residential', 0), rings: [square(0, -50, 300)] };
  const yard = { ...area('landuse', 'industrial', 0), rings: [square(0, -50, 300)] };
  expect(band([residential, meadow] as ContextFeature[], 1)).toBeDefined();
  expect(band([yard, meadow] as ContextFeature[], 1)).toBeUndefined();
});

test('a meadow bands over the meadow beside it, softly and outward only', () => {
  const features = [area('landuse', 'meadow', 0), area('landuse', 'meadow', 100)];
  const b = band(features, 1)!;
  // Outward from the second square: over the first (x < 100) by up to 8 m, and into the open.
  expect(Math.min(...b.xs)).toBeCloseTo(92, 0);
  expect(Math.max(...b.xs)).toBeCloseTo(208, 0);
  expect(new Set(b.edges)).toEqual(new Set([1, 2]));
});

test('a meadow beside industrial land is crisp there; a lawn has a mown edge', () => {
  const beside = [area('landuse', 'industrial', 0), area('landuse', 'meadow', 100)];
  const b = band(beside, 1)!;
  // No band over the industrial square: nothing reaches past x 100 minus a hair, but the far side
  // is banded into the open (with a taper at the corners).
  expect(Math.min(...b.xs)).toBeGreaterThan(99.9);
  // Over residential land, as over the open ground, it bands.
  const home = [area('landuse', 'residential', 0), area('landuse', 'meadow', 100)];
  expect(Math.min(...band(home, 1)!.xs)).toBeCloseTo(92, 0);
  const lawn = [area('landuse', 'meadow', 0), area('landuse', 'park', 100)];
  expect(new Set(band(lawn, 1)!.edges)).toEqual(new Set([3, 4]));
  expect(band([area('landuse', 'residential', 0)], 0)).toBeUndefined();
  expect(band([area('water', undefined, 0), area('landuse', 'meadow', 100)], 0)).toBeUndefined();
});

test('rock bands over the rock beside it, though crisp land closes both ends of their edge', () => {
  // The shared edge's ends meet the open ground, crisp to rock: the band tapers over the end
  // pieces only (before, over the whole edge, which left none).
  const b = band([area('landuse', 'rock', 0), area('landuse', 'rock', 100)], 1)!;
  expect(Math.min(...b.xs)).toBeCloseTo(97, 5);
  expect(Math.max(...b.xs)).toBe(100);
});

test('a field inside a forest takes the forest as its neighbour', () => {
  const forest = {
    kind: 'area',
    class: 'landuse',
    sub: 'forest',
    rings: [square(0, 0, 300)],
  } as ContextFeature;
  const field = {
    ...area('landuse', 'meadow', 100),
    rings: [square(100, 100, 100)],
  } as ContextFeature;
  const inside = { kind: 'area', class: 'landuse', sub: 'industrial', rings: [square(0, 0, 300)] };
  const b = band([forest, field], 1)!;
  expect(Math.min(...b.xs)).toBeCloseTo(94, 0);
  expect(band([inside as ContextFeature, field], 1)).toBeUndefined();
});

/** FNV-1a over a geometry's attributes' bytes, in name order. */
function hashOf(geometry: BufferGeometry) {
  let h = 0x811c9dc5;
  for (const name of Object.keys(geometry.attributes).sort()) {
    const a = geometry.getAttribute(name).array as Float32Array;
    const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i]!, 0x01000193);
  }
  return (h >>> 0).toString(16);
}
const rect = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
  { x, y },
];
const at = (cls: string, sub: string | undefined, ring: ReturnType<typeof rect>) =>
  ({ kind: 'area', class: cls, sub, rings: [ring] }) as ContextFeature;

test('the flat ground of built land or water alone, with no bands, is as it was on main', () => {
  const built = [
    at('landuse', 'residential', rect(0, 0, 120, 80)),
    at('landuse', 'industrial', rect(120, 0, 90, 80)),
    at('parking', undefined, rect(20, 20, 30, 20)),
    at('landuse', 'farmyard', rect(0, 80, 60, 40)),
  ];
  const water = [
    at('water', 'river', rect(0, 0, 120, 40)),
    at('water', 'pond', rect(0, 40, 120, 40)),
    at('landuse', 'residential', rect(120, 0, 60, 80)),
  ];
  // Hashes of main's (71d25073) ground for the same areas.
  expect(hashOf(buildContext(built).ground)).toBe('1b536a3c');
  expect(hashOf(buildContext(water).ground)).toBe('26112092');
});

test('a band over a thin strip, or from one, takes at most 40 % of its width', () => {
  // A field beside a meadow strip 5 m wide, a forest beyond it.
  const features = [
    at('landuse', 'forest', rect(0, 0, 100, 100)),
    at('landuse', 'meadow', rect(100, 0, 5, 100)),
    at('landuse', 'farmland', rect(105, 0, 100, 100)),
  ];
  const b = band(features, 2)!;
  expect(Math.min(...b.xs)).toBeCloseTo(103, 5);
  // The strip's own band, over the forest: 2 m, not 8.
  expect(Math.min(...band(features, 1)!.xs)).toBeCloseTo(98, 5);
});

/** A slope of 80 m square rising 3 m every 10 m east (a 17 degree hill), cells of 10 m. */
function hill() {
  const cols = 9,
    rows = 9;
  const bytes = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) bytes.writeInt16LE(c * 30 + ((r * 7) % 5), (r * cols + c) * 2);
  const terrain = createTerrain({
    source: 'Test elevations',
    originM: { x: 0, y: 0 },
    cellM: 10,
    cols,
    rows,
    baseM: 100,
    heights: bytes.toString('base64'),
  });
  return { terrain, ground: groundMesh(terrain, { minX: 0, minY: 0, maxX: 80, maxY: 80 }) };
}

/** The terrain ground's triangles in draw order: corners (x, h, z), surface and largest edge. */
function terrainTriangles(geometry: BufferGeometry) {
  const p = geometry.getAttribute('position'),
    s = geometry.getAttribute('surfaceIndex'),
    e = geometry.getAttribute('coverEdge');
  const index = geometry.index!;
  const triangles = [];
  for (let t = 0; t < index.count; t += 3) {
    const ids = [0, 1, 2].map((k) => index.getX(t + k));
    triangles.push({
      corners: ids.map((i) => [p.getX(i), p.getY(i), p.getZ(i)] as const),
      surface: s.getX(ids[0]!),
      edge: Math.max(...ids.map((i) => e?.getX(i) ?? 0)),
    });
  }
  return triangles;
}
const flatArea = (c: readonly (readonly [number, number, number])[]) =>
  Math.abs(
    (c[1]![0] - c[0]![0]) * (c[2]![2] - c[0]![2]) - (c[2]![0] - c[0]![0]) * (c[1]![2] - c[0]![2]),
  ) / 2;

test('on terrain a field bands over the forest below it, laid on the ground it covers', () => {
  const { terrain, ground } = hill();
  const features = [
    at('landuse', 'forest', rect(0, 0, 40, 80)),
    at('landuse', 'meadow', rect(40, 0, 40, 80)),
  ];
  const result = buildTerrainGround(ground, features);
  const triangles = terrainTriangles(result.opaque);
  const bands = triangles.filter((t) => t.edge > 0.5);
  expect(bands.length).toBeGreaterThan(0);
  const meadow = triangles.find((t) => t.edge === 0 && t.corners.every(([x]) => x > 41))!.surface;
  let banded = 0;
  for (let t = 0; t < triangles.length; t++) {
    if (triangles[t]!.edge <= 0.5) continue;
    // A run of band triangles (a part's fan) draws right after the ground it covers: the same
    // triangles at the same points, just before it.
    let end = t;
    while (end + 1 < triangles.length && triangles[end + 1]!.edge > 0.5) end++;
    const run = end - t + 1;
    for (let k = 0; k < run; k++) {
      const { corners, surface } = triangles[t + k]!;
      // The meadow's, over the forest within 6 m of the edge (woodland's width), on the ground's plane.
      expect(surface).toBe(meadow);
      for (const [x, h, z] of corners) {
        expect(x).toBeGreaterThan(33.99);
        expect(x).toBeLessThan(40.01);
        expect(h).toBeCloseTo(terrain.surfaceAt(x, z), 4);
      }
      const under = triangles[t - run + k]!;
      expect(under.edge).toBe(0);
      expect(under.corners).toEqual(corners);
      banded += flatArea(corners);
    }
    t = end;
  }
  // It covers the 6 m strip along the 80 m edge (the meadow's band into the open runs off the
  // ground), and the ground under the bands is the whole ground, once.
  expect(banded).toBeCloseTo(6 * 80, 0);
  const groundArea = triangles
    .filter((t) => t.edge <= 0.5)
    .reduce((s, t) => s + flatArea(t.corners), 0);
  expect(groundArea).toBeCloseTo(80 * 80, 1);
  // The transparent ground draws the covered triangles in the same order, on the same vertices.
  expect(result.transparent.getAttribute('position')).toBe(result.opaque.getAttribute('position'));
  const covered = terrainTriangles(result.transparent);
  expect(covered.filter((t) => t.edge > 0.5).length).toBe(bands.length);
  result.opaque.dispose();
  ground.dispose();
});

test('on terrain rock meets a meadow crisply and blends into scree', () => {
  const { ground } = hill();
  const meadow = buildTerrainGround(ground, [
    at('landuse', 'rock', rect(0, 0, 40, 80)),
    at('landuse', 'meadow', rect(40, 0, 40, 80)),
  ]);
  // The meadow bands into the open ground beyond the hill only: nothing over the rock.
  for (const t of terrainTriangles(meadow.opaque))
    if (t.edge > 0.5) for (const [x] of t.corners) expect(x).toBeGreaterThan(39.99);
  const scree = buildTerrainGround(ground, [
    at('landuse', 'rock', rect(0, 0, 40, 80)),
    at('landuse', 'rock', rect(40, 0, 40, 80)),
  ]);
  const bands = terrainTriangles(scree.opaque).filter((t) => t.edge > 0.5);
  expect(bands.length).toBeGreaterThan(0);
  for (const t of bands) for (const [x] of t.corners) expect(x).toBeGreaterThan(36.99);
  for (const r of [meadow, scree]) r.opaque.dispose();
  ground.dispose();
});

test('the terrain ground blends as NormalBlending does, opaque or not', () => {
  const material = new MeshLambertMaterial();
  blendBands(material);
  expect(material.blending).toBe(CustomBlending);
  // Colour: source alpha over one minus it; alpha: one over one minus it. A fragment of alpha 1
  // (all but the bands) writes its own colour and alpha 1, as unblended.
  expect([
    material.blendSrc,
    material.blendDst,
    material.blendSrcAlpha,
    material.blendDstAlpha,
  ]).toEqual([SrcAlphaFactor, OneMinusSrcAlphaFactor, OneFactor, OneMinusSrcAlphaFactor]);
});
