/**
 * Tiled region: the terrain's heights a tile at a time (layer `terrain-heights`, on the `ground`
 * grid of 2 km squares), so the tiled 3D view knows the ground's height under any point without
 * the whole place's grid. A tile holds the nodes of the place's terrain grid (`City['terrain']`)
 * that a bilinear sample anywhere in its square reads: the cells its square meets, at the grid's
 * own cell size, as the grid's own Int16 decimetres above its `baseM`. Sampled as
 * render3d/terrain.ts `createTerrain`'s `groundAt` samples the whole grid, so a point gets the
 * same height from its tile as the app's 3D view gives it.
 */

export const TERRAIN_HEIGHTS = 'terrain-heights';

/** A place's terrain grid (schema `City['terrain']`, by its fields): `cols` by `rows` nodes from
 * `originM`, `cellM` apart, each an Int16 of decimetres above `baseM` (little-endian, base64). */
export interface TerrainGrid {
  originM: { x: number; y: number };
  cellM: number;
  cols: number;
  rows: number;
  baseM: number;
  heights: string;
}

/** A heights tile's `extra`: its block of the grid (its first node's place, its size in nodes) and
 * the grid's cell and base. Its instance set `heights` holds `h` (Int16, row by row). */
export interface HeightsExtra {
  originM: { x: number; y: number };
  cellM: number;
  cols: number;
  rows: number;
  baseM: number;
}

/** A heights tile as the view keeps it: its block, its values (decimetres above `baseM`) and its
 * square on the ground grid. */
export interface HeightsTile extends HeightsExtra {
  key: string;
  h: Int16Array;
  square: { minX: number; minZ: number; maxX: number; maxZ: number };
}

/** The grid's heights, decoded once (base64, Int16 little-endian). */
export function decodeHeights(grid: TerrainGrid): Int16Array {
  const binary = atob(grid.heights);
  const out = new Int16Array(binary.length / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = ((binary.charCodeAt(2 * i) | (binary.charCodeAt(2 * i + 1) << 8)) << 16) >> 16;
  return out;
}

/** The block of `grid` (decoded: `heights`) a bilinear sample in the square from (`minX`, `minY`),
 * `sizeM` a side, reads, or null when the square misses the grid. At least two nodes a side. */
export function heightsBlock(
  grid: TerrainGrid,
  heights: Int16Array,
  minX: number,
  minY: number,
  sizeM: number,
): { extra: HeightsExtra; h: Int16Array } | null {
  const { originM, cellM, cols, rows } = grid;
  const maxX = originM.x + (cols - 1) * cellM,
    maxY = originM.y + (rows - 1) * cellM;
  if (minX > maxX || minY > maxY || minX + sizeM < originM.x || minY + sizeM < originM.y)
    return null;
  const span = (min: number, origin: number, count: number) => {
    let first = Math.max(0, Math.floor((min - origin) / cellM));
    let last = Math.min(count - 1, Math.ceil((min + sizeM - origin) / cellM));
    first = Math.min(first, count - 2);
    last = Math.max(last, first + 1);
    return [first, last] as const;
  };
  const [c0, c1] = span(minX, originM.x, cols);
  const [r0, r1] = span(minY, originM.y, rows);
  const w = c1 - c0 + 1,
    hgt = r1 - r0 + 1;
  const h = new Int16Array(w * hgt);
  for (let r = 0; r < hgt; r++)
    h.set(heights.subarray((r0 + r) * cols + c0, (r0 + r) * cols + c0 + w), r * w);
  return {
    extra: {
      originM: { x: originM.x + c0 * cellM, y: originM.y + r0 * cellM },
      cellM,
      cols: w,
      rows: hgt,
      baseM: grid.baseM,
    },
    h,
  };
}

/** The ground's height at (`x`, `z`) from a block, clamped to it: `createTerrain`'s `groundAt`. */
export function blockHeightAt(
  block: HeightsExtra & { h: ArrayLike<number> },
  x: number,
  z: number,
): number {
  const { originM, cellM, cols, rows, h } = block;
  const col = Math.max(0, Math.min(cols - 1, (x - originM.x) / cellM));
  const row = Math.max(0, Math.min(rows - 1, (z - originM.y) / cellM));
  const c = Math.min(cols - 2, Math.floor(col)),
    r = Math.min(rows - 2, Math.floor(row));
  const dx = col - c,
    dy = row - r;
  const i = r * cols + c;
  return (
    block.baseM +
    ((h[i]! / 10) * (1 - dx) + (h[i + 1]! / 10) * dx) * (1 - dy) +
    ((h[i + cols]! / 10) * (1 - dx) + (h[i + cols + 1]! / 10) * dx) * dy
  );
}

/**
 * The heights tiles a view holds, and the ground's height from them: from the tile whose square
 * holds the point, else from the nearest one held (clamped to its block: past the grid's edge the
 * app's grid clamps too), else none. `version` grows with each tile that joins or leaves.
 */
export class GroundHeights {
  private readonly tiles = new Map<string, HeightsTile>();
  version = 0;
  private readonly last: { version: number; c: number; r: number; tile?: HeightsTile } = {
    version: -1,
    c: 0,
    r: 0,
  };

  constructor(
    /** The ground grid: its corner and tile size (the layer's manifest). */
    private readonly grid: { origin: { x: number; z: number }; tileM: number },
  ) {}

  get size() {
    return this.tiles.size;
  }

  has(key: string) {
    return this.tiles.has(key);
  }

  add(tile: HeightsTile) {
    this.tiles.set(tile.key, tile);
    this.version++;
  }

  remove(key: string) {
    if (this.tiles.delete(key)) this.version++;
  }

  /** The key of the tile whose square holds (`x`, `z`). */
  keyAt(x: number, z: number) {
    const { origin, tileM } = this.grid;
    return `${Math.floor((x - origin.x) / tileM)}-${Math.floor((z - origin.z) / tileM)}`;
  }

  /** The height at (`x`, `z`), and whether its own tile gave it; null with no tile held. */
  sample(x: number, z: number): { h: number; exact: boolean } | null {
    // The tile of the last point asked, while the tiles held are the same: the cars ask for
    // thousands of points a frame, most in a few tiles.
    const { origin, tileM } = this.grid;
    const c = Math.floor((x - origin.x) / tileM),
      r = Math.floor((z - origin.z) / tileM);
    const last = this.last;
    let own: HeightsTile | undefined;
    if (last.version === this.version && last.c === c && last.r === r) own = last.tile;
    else {
      own = this.tiles.get(`${c}-${r}`);
      Object.assign(last, { version: this.version, c, r, tile: own });
    }
    if (own) return { h: blockHeightAt(own, x, z), exact: true };
    let best: HeightsTile | null = null,
      bestD = Infinity;
    for (const tile of this.tiles.values()) {
      const s = tile.square;
      const d = Math.hypot(
        Math.max(s.minX - x, 0, x - s.maxX),
        Math.max(s.minZ - z, 0, z - s.maxZ),
      );
      if (d < bestD || (d === bestD && best && tile.key < best.key)) {
        best = tile;
        bestD = d;
      }
    }
    return best ? { h: blockHeightAt(best, x, z), exact: false } : null;
  }
}
