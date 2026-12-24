import { shrinkGround } from './coarse-ground';
import type { LayerTile, LayerTileContent } from './layers/types';

/**
 * Large regions, Stage 1: the coarse levels, stand-ins for viewing a region from high up. A coarse
 * tile (L2 = z12, L3 = z10, L4 = z8) holds, in its square:
 * - the ground as a raster of `CELLS` by `CELLS` cells: the heights of the cells' corners (metres)
 *   and each cell's colour (its land cover, water or the plain ground, RGBA: A 0 where the region
 *   has no ground);
 * - the buildings as boxes: the middle (from the tile's corner), the sides along and across the
 *   footprint's long axis, the turn of that axis, the base and the height, the colour;
 * - the major roads as lines (points from the tile's corner, with their height) by class.
 * L2 tiles are built from the place (coarse-build.ts); an L3 tile from its four by four L2 tiles
 * and an L4 tile from its L3 tiles (`mergeCoarse`, the join's): the raster taken down four times,
 * the buildings and roads thinned to the level's. The join adds a picture of the ground to each
 * (coarse-ground.ts), finer than the cells, which the view draws where a tile has one.
 */

export const COARSE_LAYER = 'coarse';
/** The raster's cells a side. */
export const CELLS = 64;

/** What each level keeps: buildings whose box is at least `areaM2` or at least `heightM` tall, the
 * roads of `roads` classes, their lines simplified to `simplifyM`. */
export const COARSE_LEVELS: Record<
  number,
  { areaM2: number; heightM: number; roads: string[]; simplifyM: number; widthScale: number }
> = {
  12: {
    areaM2: 60,
    heightM: 20,
    roads: ['motorway', 'trunk', 'primary', 'secondary'],
    simplifyM: 8,
    widthScale: 1,
  },
  10: {
    areaM2: 2500,
    heightM: 40,
    roads: ['motorway', 'trunk', 'primary'],
    simplifyM: 40,
    widthScale: 2,
  },
  8: { areaM2: 25000, heightM: 80, roads: ['motorway', 'trunk'], simplifyM: 150, widthScale: 4 },
};

/** The road classes' widths, metres (drawn wider at the coarser levels, `widthScale`). */
export const ROAD_CLASSES = ['motorway', 'trunk', 'primary', 'secondary'] as const;
export const ROAD_WIDTH_M = [24, 20, 14, 10];

export interface CoarseTile {
  z: number;
  x: number;
  y: number;
  /** Its corner in the frame (x east, z south) and side, metres. */
  corner: { x: number; z: number };
  size: number;
  /** (CELLS + 1)² corner heights, row by row. */
  heights: Float32Array;
  /** CELLS² cells' RGBA, row by row. */
  colours: Uint8Array;
  /** The join's picture of the ground (coarse-ground.ts): GROUND_TEX² RGBA (sRGB, and the water's
   * share), row by row. */
  ground?: Uint8Array;
  buildings: {
    /** x, z of the middle from the corner; long side, short side; turn of the long side (rad). */
    at: Float32Array;
    sides: Float32Array;
    turn: Float32Array;
    /** Base and height, metres. */
    rise: Float32Array;
    colour: Uint8Array;
    /** Footprint area, m² (for the thinning). */
    area: Float32Array;
  };
  roads: {
    /** Each road's first point and its class (an index into ROAD_CLASSES). */
    first: Uint32Array;
    cls: Uint8Array;
    /** Every point: x, y (height), z, from the corner. */
    points: Float32Array;
  };
}

/** A coarse tile as a layer tile's content (layers/format.ts). */
export function coarseContent(tile: CoarseTile): LayerTileContent {
  const b = tile.buildings,
    r = tile.roads;
  return {
    instances: {
      heights: { h: { array: tile.heights, itemSize: 1 } },
      cells: { c: { array: tile.colours, itemSize: 4 } },
      ...(tile.ground ? { ground: { t: { array: tile.ground, itemSize: 4 } } } : {}),
      ...(b.turn.length
        ? {
            buildings: {
              at: { array: b.at, itemSize: 2 },
              sides: { array: b.sides, itemSize: 2 },
              turn: { array: b.turn, itemSize: 1 },
              rise: { array: b.rise, itemSize: 2 },
              colour: { array: b.colour, itemSize: 3 },
              area: { array: b.area, itemSize: 1 },
            },
          }
        : {}),
      ...(r.cls.length
        ? {
            roads: { first: { array: r.first, itemSize: 1 }, cls: { array: r.cls, itemSize: 1 } },
            points: { p: { array: r.points, itemSize: 3 } },
          }
        : {}),
    },
    extra: { z: tile.z, x: tile.x, y: tile.y, size: tile.size },
  };
}

/** A coarse tile from a decoded layer tile. */
export function coarseTile(tile: LayerTile): CoarseTile {
  const extra = tile.extra as { z: number; x: number; y: number; size: number };
  const set = (name: string, attribute: string) => tile.instances[name]?.[attribute]?.array;
  return {
    ...extra,
    corner: tile.origin,
    heights: set('heights', 'h') as Float32Array,
    colours: set('cells', 'c') as Uint8Array,
    ...(set('ground', 't') && { ground: set('ground', 't') as Uint8Array }),
    buildings: {
      at: (set('buildings', 'at') ?? new Float32Array(0)) as Float32Array,
      sides: (set('buildings', 'sides') ?? new Float32Array(0)) as Float32Array,
      turn: (set('buildings', 'turn') ?? new Float32Array(0)) as Float32Array,
      rise: (set('buildings', 'rise') ?? new Float32Array(0)) as Float32Array,
      colour: (set('buildings', 'colour') ?? new Uint8Array(0)) as Uint8Array,
      area: (set('buildings', 'area') ?? new Float32Array(0)) as Float32Array,
    },
    roads: {
      first: (set('roads', 'first') ?? new Uint32Array(0)) as Uint32Array,
      cls: (set('roads', 'cls') ?? new Uint8Array(0)) as Uint8Array,
      points: (set('points', 'p') ?? new Float32Array(0)) as Float32Array,
    },
  };
}

/** Douglas-Peucker on points (x, y, z: simplified on x and z), within `tolM`. */
export function simplify3(points: readonly number[], tolM: number): number[] {
  const n = points.length / 3;
  if (n <= 2) return points.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = points[3 * a]!,
      az = points[3 * a + 2]!,
      bx = points[3 * b]!,
      bz = points[3 * b + 2]!;
    const dx = bx - ax,
      dz = bz - az,
      len = Math.hypot(dx, dz) || 1;
    let worst = -1,
      at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((points[3 * i]! - ax) * dz - (points[3 * i + 2]! - az) * dx) / len;
      if (d > worst) [worst, at] = [d, i];
    }
    if (worst > tolM) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++)
    if (keep[i]) out.push(points[3 * i]!, points[3 * i + 1]!, points[3 * i + 2]!);
  return out;
}

/**
 * Tile (z, x, y) from its children one zoom level coarser apart (`children`: those that exist, at
 * zoom z + 2, four by four): the raster taken down four times (a corner's height from the child's
 * same corner, a cell's colour the mean of its sixteen that have ground), the buildings and roads
 * thinned to level z's.
 */
export function mergeCoarse(
  z: number,
  x: number,
  y: number,
  corner: { x: number; z: number },
  size: number,
  children: readonly CoarseTile[],
): CoarseTile | null {
  if (!children.length) return null;
  const keep = COARSE_LEVELS[z];
  if (!keep) throw new Error(`No coarse level at z${z}`);
  const heights = new Float32Array((CELLS + 1) ** 2);
  const sums = new Float64Array(CELLS * CELLS * 4);
  const counts = new Uint16Array(CELLS * CELLS);
  const at: number[] = [],
    sides: number[] = [],
    turn: number[] = [],
    rise: number[] = [],
    colour: number[] = [],
    area: number[] = [];
  const first: number[] = [],
    cls: number[] = [],
    points: number[] = [];
  for (const child of children) {
    const ci = child.x - 4 * x,
      cj = child.y - 4 * y;
    if (ci < 0 || cj < 0 || ci > 3 || cj > 3 || child.z !== z + 2)
      throw new Error(`coarse ${z}/${x}/${y}: ${child.z}/${child.x}/${child.y} is not a child`);
    // Its corners on the parent's lattice: every fourth.
    for (let r = 0; r <= CELLS; r += 4)
      for (let c = 0; c <= CELLS; c += 4) {
        const pr = (cj * CELLS + r) / 4,
          pc = (ci * CELLS + c) / 4;
        heights[pr * (CELLS + 1) + pc] = child.heights[r * (CELLS + 1) + c]!;
      }
    for (let r = 0; r < CELLS; r++)
      for (let c = 0; c < CELLS; c++) {
        const k = 4 * (r * CELLS + c);
        if (!child.colours[k + 3]) continue;
        const p = Math.floor((cj * CELLS + r) / 4) * CELLS + Math.floor((ci * CELLS + c) / 4);
        for (let ch = 0; ch < 3; ch++)
          sums[4 * p + ch] = sums[4 * p + ch]! + child.colours[k + ch]!;
        counts[p] = counts[p]! + 1;
      }
    const dx = child.corner.x - corner.x,
      dz = child.corner.z - corner.z;
    const b = child.buildings;
    for (let i = 0; i < b.turn.length; i++) {
      if (b.area[i]! < keep.areaM2 && b.rise[2 * i + 1]! < keep.heightM) continue;
      at.push(b.at[2 * i]! + dx, b.at[2 * i + 1]! + dz);
      sides.push(b.sides[2 * i]!, b.sides[2 * i + 1]!);
      turn.push(b.turn[i]!);
      rise.push(b.rise[2 * i]!, b.rise[2 * i + 1]!);
      colour.push(b.colour[3 * i]!, b.colour[3 * i + 1]!, b.colour[3 * i + 2]!);
      area.push(b.area[i]!);
    }
    const r = child.roads;
    for (let i = 0; i < r.cls.length; i++) {
      if (!keep.roads.includes(ROAD_CLASSES[r.cls[i]!]!)) continue;
      const end = i + 1 < r.first.length ? r.first[i + 1]! : r.points.length / 3;
      const line: number[] = [];
      for (let k = r.first[i]!; k < end; k++)
        line.push(r.points[3 * k]! + dx, r.points[3 * k + 1]!, r.points[3 * k + 2]! + dz);
      const simple = simplify3(line, keep.simplifyM);
      first.push(points.length / 3);
      cls.push(r.cls[i]!);
      points.push(...simple);
    }
  }
  const colours = new Uint8Array(CELLS * CELLS * 4);
  for (let p = 0; p < CELLS * CELLS; p++) {
    if (!counts[p]) continue;
    for (let ch = 0; ch < 3; ch++) colours[4 * p + ch] = Math.round(sums[4 * p + ch]! / counts[p]!);
    colours[4 * p + 3] = 255;
  }
  const pictures = children.flatMap((c) =>
    c.ground ? [{ i: c.x - 4 * x, j: c.y - 4 * y, ground: c.ground }] : [],
  );
  return {
    z,
    x,
    y,
    corner,
    size,
    heights,
    colours,
    ...(pictures.length && { ground: shrinkGround(pictures, colours) }),
    buildings: {
      at: Float32Array.from(at),
      sides: Float32Array.from(sides),
      turn: Float32Array.from(turn),
      rise: Float32Array.from(rise),
      colour: Uint8Array.from(colour),
      area: Float32Array.from(area),
    },
    roads: {
      first: Uint32Array.from(first),
      cls: Uint8Array.from(cls),
      points: Float32Array.from(points),
    },
  };
}
