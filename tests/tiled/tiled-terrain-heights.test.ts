import { describe, expect, it } from 'vitest';
import { createTerrain } from '../../src/render3d/terrain';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import {
  decodeHeights,
  GroundHeights,
  heightsBlock,
  TERRAIN_HEIGHTS,
  type HeightsExtra,
  type HeightsTile,
  type TerrainGrid,
} from '../../src/tiled/layers/terrain/heights';

// Tiled region: the terrain's heights a tile at a time, on a made-up hill: through the layer tile
// format, the heights tiles give the app's ground heights (render3d/terrain.ts), the nearest tile's
// while a point's own is missing.

const FAR_M = 2000;
const ORIGIN = { x: -2000, z: -2000 };

/** A hill with a ridge, on a 10 m grid whose lines miss the tiles' edges (x = 0, z = 0). */
function hill(): TerrainGrid & { source: string } {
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

/** Ground tile (c, r)'s heights, through the layer tile format, as the page keeps them. */
function tile(grid: TerrainGrid, c: number, r: number): HeightsTile | null {
  const minX = ORIGIN.x + c * FAR_M,
    minZ = ORIGIN.z + r * FAR_M;
  const block = heightsBlock(grid, decodeHeights(grid), minX, minZ, FAR_M);
  if (!block) return null;
  const encoded = encodeLayerTile(
    TERRAIN_HEIGHTS,
    `${c}-${r}`,
    { x: minX, z: minZ },
    {
      instances: { heights: { h: { array: block.h, itemSize: 1 } } },
      extra: block.extra,
    },
  )!;
  const decoded = decodeLayerTile(encoded.bytes);
  return {
    ...(decoded.extra as HeightsExtra),
    key: decoded.key,
    h: decoded.instances.heights!.h!.array as Int16Array,
    square: { minX, minZ, maxX: minX + FAR_M, maxZ: minZ + FAR_M },
  };
}

describe('tiled region: terrain heights', () => {
  it('give the ground the app gives, the nearest tile while one is missing', () => {
    const grid = hill();
    const terrain = createTerrain(grid, []);
    const ground = new GroundHeights({ origin: ORIGIN, tileM: FAR_M });
    expect(ground.sample(0, 0)).toBeNull();
    // Tile 1-1 (x, z from 0 to 2,000) alone: its own points exact, the rest from it, clamped.
    ground.add(tile(grid, 1, 1)!);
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
      ground.add(tile(grid, c, r)!);
    expect(ground.version).toBe(4);
    // Everywhere, on the seams, between grid lines and past the grid's edge: the app's height.
    let worst = 0;
    for (let k = 0; k < 2000; k++) {
      const x = -1100 + ((k * 7919) % 2200),
        z = -1100 + ((k * 104729) % 2200) + (k % 3) * 0.37;
      const got = ground.sample(x, z)!;
      expect(got.exact).toBe(true);
      worst = Math.max(worst, Math.abs(got.h - terrain.groundAt(x, z)));
    }
    expect(worst).toBeLessThan(1e-9);
    // A tile beyond the grid has no heights.
    expect(tile(grid, 3, 3)).toBeNull();
    ground.remove('0-0');
    expect(ground.version).toBe(5);
    expect(ground.sample(-10, -10)!.exact).toBe(false);
  });
});
