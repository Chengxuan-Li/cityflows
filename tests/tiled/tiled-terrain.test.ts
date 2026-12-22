import { describe, expect, it } from 'vitest';
import type { CompiledCity } from '../../src/network';
import { mapPalettes } from '../../src/render/style';
import { createTerrain } from '../../src/render3d/terrain';
import type { City, ContextFeature } from '../../src/schema';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import { builders as groundBuilders } from '../../src/tiled/layers/ground/build';
import { terrainHeights } from '../../src/tiled/layers/terrain/build';
import {
  GroundHeights,
  type HeightsExtra,
  type HeightsTile,
} from '../../src/tiled/layers/terrain/heights';
import type { LayerBuildContext, LayerTile } from '../../src/tiled/layers/types';
import { builders as waterBuilders } from '../../src/tiled/layers/water/build';

// Tiled region: a place with terrain in the tiled layers (src/tiled/layers/terrain, the `ground`
// layer on terrain), on a made-up hill: the heights tiles give the app's ground heights, and the
// terrain's ground tiles meet on the same vertices across their seams.

const FAR_M = 2000;

/** A hill with a ridge, on a 10 m grid whose lines miss the tiles' edges (x = 0, z = 0). */
function hill(): NonNullable<City['terrain']> {
  const cols = 181,
    rows = 171,
    cellM = 10;
  const originM = { x: -903, y: -847 };
  const bytes = new Uint8Array(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const x = originM.x + c * cellM,
        y = originM.y + r * cellM;
      const m =
        180 * Math.exp(-(x * x + y * y) / (2 * 450 ** 2)) +
        25 * Math.sin(x / 130) * Math.cos(y / 170);
      const v = Math.round(m * 10);
      bytes[2 * (r * cols + c)] = v & 0xff;
      bytes[2 * (r * cols + c) + 1] = (v >> 8) & 0xff;
    }
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return { source: 'test', originM, cellM, cols, rows, baseM: 600, heights: btoa(binary) };
}

const square = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

/** Areas across both seams: a meadow, a wood and a pond (a patch the terrain lowers). */
const features: ContextFeature[] = [
  { kind: 'area', class: 'green', sub: 'grass', rings: [square(-300, -260, 310, 240)] },
  { kind: 'area', class: 'landuse', sub: 'forest', rings: [square(-700, 120, -20, 640)] },
  { kind: 'area', class: 'water', rings: [square(-60, -90, 70, 55)] },
];

function context(): LayerBuildContext {
  const grid = hill();
  const source = {
    terrain: grid,
    context: { features },
  } as unknown as LayerBuildContext['source'];
  return {
    place: 'hill',
    compiled: { roads: [] } as unknown as CompiledCity,
    source,
    painted: undefined as never,
    heights: { terrain: createTerrain(grid, features) } as LayerBuildContext['heights'],
    origin: { x: -2000, y: -2000 },
    cols: 8,
    rows: 8,
    tileM: 500,
    farM: FAR_M,
    palette: mapPalettes.light,
  };
}

/** A ground-grid tile through the tile format, as the page gets it. */
function roundTrip(name: string, ctx: LayerBuildContext, c: number, r: number) {
  const builder = [...groundBuilders, ...waterBuilders, terrainHeights].find(
    (b) => b.name === name,
  )!;
  const content = builder.tile(ctx, c, r);
  const origin = { x: ctx.origin.x + c * FAR_M, z: ctx.origin.y + r * FAR_M };
  const encoded = content && encodeLayerTile(name, `${c}-${r}`, origin, content);
  return encoded ? decodeLayerTile(encoded.bytes) : null;
}

function heightsTile(tile: LayerTile): HeightsTile {
  const extra = tile.extra as HeightsExtra;
  return {
    ...extra,
    key: tile.key,
    h: tile.instances.heights!.h!.array as Int16Array,
    square: {
      minX: tile.origin.x,
      minZ: tile.origin.z,
      maxX: tile.origin.x + FAR_M,
      maxZ: tile.origin.z + FAR_M,
    },
  };
}

describe('tiled region: terrain', () => {
  it('heights tiles give the ground the app gives, nearest tile first while one is missing', () => {
    const ctx = context();
    terrainHeights.prepare?.(ctx);
    const ground = new GroundHeights({ origin: { x: -2000, z: -2000 }, tileM: FAR_M });
    expect(ground.sample(0, 0)).toBeNull();
    const terrain = ctx.heights.terrain;
    // Tile 1-1 (x, z from 0 to 2,000) alone: its own points exact, the rest from it, clamped.
    ground.add(heightsTile(roundTrip('terrain-heights', ctx, 1, 1)!));
    expect(ground.sample(150, 230)).toEqual({ h: expect.any(Number), exact: true });
    expect(ground.sample(150, 230)!.h).toBeCloseTo(terrain.groundAt(150, 230), 6);
    expect(ground.sample(-400, 300)!.exact).toBe(false);
    // Clamped to its block, whose first column is the grid line just west of its square (x = -3).
    expect(ground.sample(-400, 300)!.h).toBeCloseTo(terrain.groundAt(-3, 300), 6);
    for (const [c, r] of [
      [0, 0],
      [1, 0],
      [0, 1],
    ] as const)
      ground.add(heightsTile(roundTrip('terrain-heights', ctx, c, r)!));
    expect(ground.version).toBe(4);
    // Everywhere, on the seams, between grid lines and past the grid's edge (clamped as the app
    // clamps): the app's height.
    let worst = 0;
    for (let k = 0; k < 2000; k++) {
      const x = -1100 + ((k * 7919) % 2200),
        z = -1100 + ((k * 104729) % 2200) + (k % 3) * 0.37;
      const got = ground.sample(x, z)!;
      expect(got.exact).toBe(true);
      worst = Math.max(worst, Math.abs(got.h - terrain.groundAt(x, z)));
    }
    for (const [x, z] of [
      [0, 0],
      [0, -333.3],
      [512.25, 0],
      [-903, -847],
      [897, 853],
    ] as const)
      worst = Math.max(worst, Math.abs(ground.sample(x, z)!.h - terrain.groundAt(x, z)));
    expect(worst).toBeLessThan(1e-9);
    // A tile beyond the grid has no heights.
    expect(roundTrip('terrain-heights', ctx, 3, 3)).toBeNull();
    ground.remove('0-0');
    expect(ground.version).toBe(5);
    expect(ground.sample(-10, -10)!.exact).toBe(false);
  });

  it('the terrain ground meets on the same vertices across its tiles seams', () => {
    const ctx = context();
    const builder = groundBuilders.find((b) => b.name === 'ground')!;
    builder.prepare?.(ctx);
    const tiles = new Map<string, LayerTile>();
    for (let r = 0; r < 2; r++)
      for (let c = 0; c < 2; c++) {
        const tile = roundTrip('ground', ctx, c, r)!;
        // The terrain's ground, not the flat surroundings.
        expect(Object.keys(tile.meshes)).toEqual(['terrain']);
        tiles.set(`${c}-${r}`, tile);
      }
    /** A tile's vertices on the line `axis` (0: x, 2: z) = `at`, world, as sorted strings. */
    const onLine = (tile: LayerTile, axis: 0 | 2, at: number) => {
      const p = tile.meshes.terrain!.attributes.position!.array;
      const out = new Set<string>();
      for (let i = 0; i < p.length; i += 3) {
        const x = p[i]! + tile.origin.x,
          y = p[i + 1]!,
          z = p[i + 2]! + tile.origin.z;
        if ((axis === 0 ? x : z) === at) out.add(`${x},${y},${z}`);
      }
      return [...out].sort();
    };
    const seams = [
      [tiles.get('0-0')!, tiles.get('1-0')!, 0],
      [tiles.get('0-1')!, tiles.get('1-1')!, 0],
      [tiles.get('0-0')!, tiles.get('0-1')!, 2],
      [tiles.get('1-0')!, tiles.get('1-1')!, 2],
    ] as const;
    // Each side's points on the seam lie on the other side's: the same heights, no gap (a tile
    // made alone may add a point where a flat stretch's merged triangles meet its edge).
    const along = (key: string, axis: 0 | 2) => {
      const [x, y, z] = key.split(',').map(Number) as [number, number, number];
      return [axis === 0 ? z : x, y] as const;
    };
    for (const [a, b, axis] of seams) {
      const left = onLine(a, axis, 0).map((k) => along(k, axis)),
        right = onLine(b, axis, 0).map((k) => along(k, axis));
      expect(left.length).toBeGreaterThan(50);
      for (const [from, to] of [
        [left, right],
        [right, left],
      ] as const)
        for (const [u, h] of from) {
          const sorted = [...to].sort((p, q) => p[0] - q[0]);
          const k = sorted.findIndex(([v]) => v >= u - 1e-4);
          expect(k).toBeGreaterThanOrEqual(0);
          const [u1, h1] = sorted[k]!;
          if (Math.abs(u1 - u) < 1e-4) {
            expect(Math.abs(h1 - h)).toBeLessThan(1e-3);
            continue;
          }
          const [u0, h0] = sorted[k - 1]!;
          expect(Math.abs(h0 + ((h1 - h0) * (u - u0)) / (u1 - u0) - h)).toBeLessThan(1e-3);
        }
    }
    // On the ground: its vertices 2.5 cm under the terrain's surface (the pond's lower).
    const terrain = ctx.heights.terrain;
    const tile = tiles.get('1-1')!;
    const p = tile.meshes.terrain!.attributes.position!.array;
    let off = 0;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i]! + tile.origin.x,
        z = p[i + 2]! + tile.origin.z;
      if (x > 80 && z > 80)
        off = Math.max(off, Math.abs(p[i + 1]! + 0.025 - terrain.surfaceAt(x, z)));
    }
    expect(off).toBeLessThan(0.01);
  });

  it('builds the terrain ground by area (a shard) as the whole place builds it there', () => {
    // Small ground tiles (400 m) so that an area of four of them sits inside the hill's grid.
    const sizeM = 400;
    const encoded = (ctx: LayerBuildContext, c: number, r: number) => {
      const content = builder.tile(ctx, c, r);
      const origin = { x: ctx.origin.x + c * sizeM, z: ctx.origin.y + r * sizeM };
      return content && encodeLayerTile('ground', `${c}-${r}`, origin, content)!.bytes;
    };
    const builder = groundBuilders.find((b) => b.name === 'ground')!;
    const whole = { ...context(), farM: sizeM };
    builder.prepare?.(whole);
    const tiles = [4, 5].flatMap((c) => [4, 5].map((r) => [c, r, encoded(whole, c, r)] as const));
    const outside = encoded(whole, 2, 3);
    // (The builder keeps one place's ground at a time: the whole's is let go here.)
    const byArea = { ...context(), farM: sizeM, byArea: true };
    builder.prepare?.(byArea);
    builder.prepareArea?.(byArea, { minX: -400, minY: -400, maxX: 400, maxY: 400 });
    for (const [c, r, bytes] of tiles) {
      expect(bytes!.length).toBeGreaterThan(1000);
      expect(encoded(byArea, c, r)).toEqual(bytes);
    }
    // A tile of the terrain ground is made from the tile alone (step 3): one outside the area
    // is the whole's too.
    expect(outside).not.toBeNull();
    expect(encoded(byArea, 2, 3)).toEqual(outside);
  });

  it('a place with terrain has its far water, without a footprint', () => {
    const ctx = context();
    // The pond (x -60 to 70, z -90 to 55) lies about the four far squares' corner.
    const tiles = [0, 1, 2, 3].flatMap((k) => roundTrip('water-far', ctx, k % 2, k >> 1) ?? []);
    expect(tiles.length).toBeGreaterThan(0);
    for (const tile of tiles) {
      expect(tile.meshes.surface).toBeDefined();
      expect(tile.meshes.footprint).toBeUndefined();
      expect(tile.extra).toMatchObject({ terrain: true });
    }
    // The near tiles (with their bridge piers' feet, from the painted city this test has not):
    // tests/tiled/tiled-terrain-water.test.ts.
  });
});
