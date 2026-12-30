import { COARSE_LAYER } from './format';
import { sizeAt, type GlobalGrid } from './grid';
import type { LayerTile, LayerTileContent } from './layers/tile';

/**
 * Large regions, Stage 1: the coarse levels, stand-ins for viewing a region from high up. A coarse
 * tile (z8 to z13, every zoom) holds, in its square:
 * - the ground as a raster of `CELLS` by `CELLS` cells: the heights of the cells' corners (metres)
 *   and each cell's colour (its land cover, water or the plain ground, RGBA: A 0 where the region
 *   has no ground);
 * - the buildings as boxes: the middle (from the tile's corner), the sides along and across the
 *   footprint's long axis, the turn of that axis, the base and the height, the colour;
 * - the major roads as lines (points from the tile's corner, with their height) by class.
 * The units build the z12 tiles (L2, coarse-build.ts); the join makes the others from them, never
 * from the units' inputs: each z13 tile from its quarter of a z12 tile (`splitCoarse`, its heights
 * and its picture from the pack's z14 tiles), a z11 tile from its two by two z12 tiles, a z10 from
 * its four by four z12, a z9 from its two by two z10 and a z8 from its four by four z10
 * (`mergeCoarse`). The join adds a picture of the ground to each (`GROUND_TEX` texels a side,
 * finer than the cells: painted by the build from the detailed levels' tiles, taken down for the
 * coarser levels by `shrinkGround`), which the view draws where a tile has one.
 *
 * Each level has a geometric error (`coarseErrorM`): its picture's texel, the finest of what it
 * draws (its cells are four texels; the buildings it leaves out are smaller than it). A view that
 * refines a tile once its error is over 2 px on screen shows it from `errorM * focalPx / 2` out; a
 * box there spans `2 * sideM / errorM` px, so a level keeps a box only where its long side or its
 * height is at least the error (`keepsBox`: 2 px where the level shows nearest, 1 px where its
 * parent takes over); the picture carries the rest as their roofs' colours.
 */

export { COARSE_LAYER };
/** The raster's cells a side. */
export const CELLS = 64;
/** The ground picture's texels a side. */
export const GROUND_TEX = 256;

/** Linear light as an sRGB byte, to a multiple of 4 (a third less to gzip, below what shows). */
export const srgb = (v: number) =>
  Math.min(
    252,
    (Math.round(
      255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(Math.max(0, v), 1 / 2.4) - 0.055),
    ) +
      2) &
      ~3,
  );
/** An sRGB byte's linear light. */
export const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});
/** An sRGB hex colour as linear numbers. */
export const linearOf = (hex: number) =>
  [LINEAR[(hex >> 16) & 255]!, LINEAR[(hex >> 8) & 255]!, LINEAR[hex & 255]!] as const;

/** The far roads' and the roofs' colours as the picture shows them against the detailed levels
 * (gains in linear light, flat and pitched roofs), fitted by the build that paints the picture
 * (Frankfurt's coarse-ground.ts; docs/decisions/2026-12-20-large-regions-plan.md); the view draws
 * the coarse levels' boxes with the roofs' too. */
export const ROAD_GAIN = [0.725, 0.761, 0.503] as const;
export const ROOF_SEEN = { flat: [0.354, 0.365, 0.295], pitched: [0.329, 0.266, 0.189] } as const;
/** TASK-728: a roof's own colour (linear) as the picture and the boxes show it: by the gain the flat
 * roof's took (`ROOF_SEEN.flat` against the model city's flat roof as the far tier draws it, the
 * mean of its two greys, style-looks.ts `modelBuilding`). */
export const ROOF_LIGHT = ROOF_SEEN.flat.map(
  (seen, k) => seen / ((linearOf(0xa9a6a0)[k]! + linearOf(0xc8c4bc)[k]!) / 2),
) as unknown as readonly [number, number, number];

/** What a unit's build puts in its z12 tiles (coarse-build.ts): buildings at least `areaM2` or
 * `heightM` tall. The join thins them to each level's (`keepsBox`). */
export const UNIT_KEEP = { areaM2: 60, heightM: 20 };

/** Each level's roads: the `roads` classes, their lines simplified to `simplifyM` (a z13 tile keeps
 * its z12 tile's lines as they are), drawn `widthScale` times their width (some 0.5 px at least
 * where the level shows nearest). */
export const COARSE_LEVELS: Record<
  number,
  { roads: string[]; simplifyM: number; widthScale: number }
> = {
  13: { roads: ['motorway', 'trunk', 'primary', 'secondary'], simplifyM: 0, widthScale: 1 },
  12: { roads: ['motorway', 'trunk', 'primary', 'secondary'], simplifyM: 8, widthScale: 1 },
  11: { roads: ['motorway', 'trunk', 'primary', 'secondary'], simplifyM: 20, widthScale: 1.4 },
  10: { roads: ['motorway', 'trunk', 'primary'], simplifyM: 40, widthScale: 2 },
  9: { roads: ['motorway', 'trunk'], simplifyM: 80, widthScale: 2.8 },
  8: { roads: ['motorway', 'trunk'], simplifyM: 150, widthScale: 4 },
};

/** A coarse tile's geometric error, metres, from its side: its picture's texel. */
export const coarseErrorM = (size: number) => size / GROUND_TEX;

/** The coarse levels' errors on a grid, by zoom, to the centimetre: the release's
 * `join.coarse.levels`. */
export const coarseLevels = (grid: GlobalGrid) =>
  Object.fromEntries(
    Object.keys(COARSE_LEVELS)
      .map(Number)
      .sort((a, b) => a - b)
      .map((z) => [String(z), { errorM: Math.round(coarseErrorM(sizeAt(grid, z)) * 100) / 100 }]),
  );

/** Whether a level of error `errorM` keeps a box of long side `longM` and height `heightM`. */
export const keepsBox = (longM: number, heightM: number, errorM: number) =>
  Math.max(longM, heightM) >= errorM;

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
  /** The join's picture of the ground: GROUND_TEX² RGBA (sRGB, and the water's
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
    /** TASK-728: its roof's colour as the far tier draws it (the join's far roofs, far-roofs.ts
     * `roofColourOf`), sRGB, and 255 where one was found, else 0 (a tile before them: all 0). */
    roof: Uint8Array;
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
              // (Only where a roof was found: a tile without is stored as before it.)
              ...(b.roof.some((v, k) => k % 4 === 3 && v > 0) && {
                roof: { array: b.roof, itemSize: 4 },
              }),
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
      roof: (set('buildings', 'roof') ??
        new Uint8Array(4 * (set('buildings', 'turn')?.length ?? 0))) as Uint8Array,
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

/** A tile's buildings and roads as they are gathered (`Parts.add`), then as arrays. */
class Parts {
  at: number[] = [];
  sides: number[] = [];
  turn: number[] = [];
  rise: number[] = [];
  colour: number[] = [];
  area: number[] = [];
  roof: number[] = [];
  first: number[] = [];
  cls: number[] = [];
  points: number[] = [];

  /** Tile `from`'s buildings that level `z` of error `errorM` keeps and its roads of `z`'s
   * classes, simplified to `z`'s, moved by (`dx`, `dz`); only those `mine` says (by the middle of a
   * building, the middle point of a road). */
  add(
    from: CoarseTile,
    z: number,
    errorM: number,
    dx: number,
    dz: number,
    mine: (x: number, z: number) => boolean = () => true,
  ) {
    const keep = COARSE_LEVELS[z];
    if (!keep) throw new Error(`No coarse level at z${z}`);
    const b = from.buildings;
    for (let i = 0; i < b.turn.length; i++) {
      if (!keepsBox(b.sides[2 * i]!, b.rise[2 * i + 1]!, errorM)) continue;
      if (!mine(b.at[2 * i]!, b.at[2 * i + 1]!)) continue;
      this.at.push(b.at[2 * i]! + dx, b.at[2 * i + 1]! + dz);
      this.sides.push(b.sides[2 * i]!, b.sides[2 * i + 1]!);
      this.turn.push(b.turn[i]!);
      this.rise.push(b.rise[2 * i]!, b.rise[2 * i + 1]!);
      this.colour.push(b.colour[3 * i]!, b.colour[3 * i + 1]!, b.colour[3 * i + 2]!);
      this.area.push(b.area[i]!);
      for (let k = 0; k < 4; k++) this.roof.push(b.roof[4 * i + k]!);
    }
    const r = from.roads;
    for (let i = 0; i < r.cls.length; i++) {
      if (!keep.roads.includes(ROAD_CLASSES[r.cls[i]!]!)) continue;
      const start = r.first[i]!,
        end = i + 1 < r.first.length ? r.first[i + 1]! : r.points.length / 3;
      const middle = (start + end) >> 1;
      if (!mine(r.points[3 * middle]!, r.points[3 * middle + 2]!)) continue;
      const line: number[] = [];
      for (let k = start; k < end; k++)
        line.push(r.points[3 * k]! + dx, r.points[3 * k + 1]!, r.points[3 * k + 2]! + dz);
      this.first.push(this.points.length / 3);
      this.cls.push(r.cls[i]!);
      for (const v of keep.simplifyM ? simplify3(line, keep.simplifyM) : line) this.points.push(v);
    }
  }

  done(): Pick<CoarseTile, 'buildings' | 'roads'> {
    return {
      buildings: {
        at: Float32Array.from(this.at),
        sides: Float32Array.from(this.sides),
        turn: Float32Array.from(this.turn),
        rise: Float32Array.from(this.rise),
        colour: Uint8Array.from(this.colour),
        area: Float32Array.from(this.area),
        roof: Uint8Array.from(this.roof),
      },
      roads: {
        first: Uint32Array.from(this.first),
        cls: Uint8Array.from(this.cls),
        points: Float32Array.from(this.points),
      },
    };
  }
}

/** A unit's z12 tile thinned to its level's buildings (`keepsBox`), its roads as they are. */
export function thinCoarse(tile: CoarseTile): CoarseTile {
  const errorM = coarseErrorM(tile.size);
  const b = tile.buildings;
  const kept: number[] = [];
  for (let i = 0; i < b.turn.length; i++)
    if (keepsBox(b.sides[2 * i]!, b.rise[2 * i + 1]!, errorM)) kept.push(i);
  const pick = <T extends Float32Array | Uint8Array>(a: T, n: number) => {
    const out = new (a.constructor as new (length: number) => T)(kept.length * n);
    kept.forEach((i, k) => out.set(a.subarray(n * i, n * i + n), n * k));
    return out;
  };
  return {
    ...tile,
    buildings: {
      at: pick(b.at, 2),
      sides: pick(b.sides, 2),
      turn: pick(b.turn, 1),
      rise: pick(b.rise, 2),
      colour: pick(b.colour, 3),
      area: pick(b.area, 1),
      roof: pick(b.roof, 4),
    },
  };
}

/**
 * Tile (z, x, y) from its children (`children`: those that exist, all at one finer zoom, z + 1 two
 * by two or z + 2 four by four): the raster taken down two or four times (a corner's height from
 * the child's same corner, a cell's colour the mean of its four or sixteen that have ground), the
 * buildings and roads thinned to level z's, the children's pictures taken down likewise.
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
  const f = 2 ** (children[0]!.z - z);
  if (f !== 2 && f !== 4) throw new Error(`coarse ${z}/${x}/${y}: children at z${children[0]!.z}`);
  const errorM = coarseErrorM(size);
  const heights = new Float32Array((CELLS + 1) ** 2);
  const sums = new Float64Array(CELLS * CELLS * 4);
  const counts = new Uint16Array(CELLS * CELLS);
  const parts = new Parts();
  for (const child of children) {
    const ci = child.x - f * x,
      cj = child.y - f * y;
    if (ci < 0 || cj < 0 || ci >= f || cj >= f || child.z !== children[0]!.z)
      throw new Error(`coarse ${z}/${x}/${y}: ${child.z}/${child.x}/${child.y} is not a child`);
    // Its corners on the parent's lattice: every f-th.
    for (let r = 0; r <= CELLS; r += f)
      for (let c = 0; c <= CELLS; c += f) {
        const pr = (cj * CELLS + r) / f,
          pc = (ci * CELLS + c) / f;
        heights[pr * (CELLS + 1) + pc] = child.heights[r * (CELLS + 1) + c]!;
      }
    for (let r = 0; r < CELLS; r++)
      for (let c = 0; c < CELLS; c++) {
        const k = 4 * (r * CELLS + c);
        if (!child.colours[k + 3]) continue;
        const p = Math.floor((cj * CELLS + r) / f) * CELLS + Math.floor((ci * CELLS + c) / f);
        for (let ch = 0; ch < 3; ch++)
          sums[4 * p + ch] = sums[4 * p + ch]! + child.colours[k + ch]!;
        counts[p] = counts[p]! + 1;
      }
    parts.add(child, z, errorM, child.corner.x - corner.x, child.corner.z - corner.z);
  }
  const colours = new Uint8Array(CELLS * CELLS * 4);
  for (let p = 0; p < CELLS * CELLS; p++) {
    if (!counts[p]) continue;
    for (let ch = 0; ch < 3; ch++) colours[4 * p + ch] = Math.round(sums[4 * p + ch]! / counts[p]!);
    colours[4 * p + 3] = 255;
  }
  const pictures = children.flatMap((c) =>
    c.ground ? [{ i: c.x - f * x, j: c.y - f * y, ground: c.ground }] : [],
  );
  return {
    z,
    x,
    y,
    corner,
    size,
    heights,
    colours,
    ...(pictures.length && { ground: shrinkGround(pictures, colours, f) }),
    ...parts.done(),
  };
}

/**
 * Quarter (`i`, `j`) of z12 (or any) tile `parent` as its own tile at zoom + 1: its cells each of
 * the parent's taken as two by two, the buildings whose middle lies in it that level keeps, the
 * roads whose middle point lies in it, as they are. Its corners' heights are `heights` where the
 * pack has the terrain there (the parent's are every second of them), else the parent's mesh's
 * (bilinear); `ground` its picture.
 */
export function splitCoarse(
  parent: CoarseTile,
  i: number,
  j: number,
  heights: Float32Array | null,
  ground: Uint8Array | null,
): CoarseTile {
  const size = parent.size / 2,
    half = CELLS / 2;
  const corner = { x: parent.corner.x + i * size, z: parent.corner.z + j * size };
  const n = CELLS + 1;
  let h = heights;
  if (!h) {
    h = new Float32Array(n * n);
    const at = (r: number, c: number) => parent.heights[r * n + c]!;
    for (let r = 0; r <= CELLS; r++)
      for (let c = 0; c <= CELLS; c++) {
        const pr = j * half + r / 2,
          pc = i * half + c / 2;
        const r0 = Math.min(CELLS - 1, Math.floor(pr)),
          c0 = Math.min(CELLS - 1, Math.floor(pc));
        const u = pc - c0,
          v = pr - r0;
        h[r * n + c] =
          (at(r0, c0) * (1 - u) + at(r0, c0 + 1) * u) * (1 - v) +
          (at(r0 + 1, c0) * (1 - u) + at(r0 + 1, c0 + 1) * u) * v;
      }
  }
  const colours = new Uint8Array(CELLS * CELLS * 4);
  for (let r = 0; r < CELLS; r++)
    for (let c = 0; c < CELLS; c++) {
      const k = 4 * ((j * half + (r >> 1)) * CELLS + i * half + (c >> 1));
      colours.set(parent.colours.subarray(k, k + 4), 4 * (r * CELLS + c));
    }
  const parts = new Parts();
  const x0 = i * size,
    z0 = j * size;
  parts.add(
    parent,
    parent.z + 1,
    coarseErrorM(size),
    -x0,
    -z0,
    (x, z) => x >= x0 && x < x0 + size && z >= z0 && z < z0 + size,
  );
  return {
    z: parent.z + 1,
    x: 2 * parent.x + i,
    y: 2 * parent.y + j,
    corner,
    size,
    heights: h,
    colours,
    ...(ground && { ground }),
    ...parts.done(),
  };
}

/** A coarser tile's picture from its children's (`f` by `f` of them, at zoom + 1 or + 2: `children`
 * those that exist, at their place `i`, `j`), each taken down `f` times (the mean in linear light);
 * where a child is missing, the cell's colour of the coarser tile (`cells`). */
export function shrinkGround(
  children: readonly { i: number; j: number; ground: Uint8Array }[],
  cells: Uint8Array,
  f = 4,
): Uint8Array {
  const n = GROUND_TEX,
    part = n / f;
  const out = new Uint8Array(n * n * 4);
  const done = new Uint8Array(n * n);
  for (const { i, j, ground } of children)
    for (let r = 0; r < part; r++)
      for (let c = 0; c < part; c++) {
        const t = (j * part + r) * n + i * part + c;
        for (let ch = 0; ch < 4; ch++) {
          let s = 0;
          for (let dr = 0; dr < f; dr++)
            for (let dc = 0; dc < f; dc++) {
              const v = ground[4 * ((f * r + dr) * n + f * c + dc) + ch]!;
              s += ch < 3 ? LINEAR[v]! : v;
            }
          out[4 * t + ch] = ch < 3 ? srgb(s / (f * f)) : Math.round(s / (f * f));
        }
        done[t] = 1;
      }
  for (let t = 0; t < n * n; t++) {
    if (done[t]) continue;
    const r = Math.floor(t / n),
      c = t % n;
    const cell = 4 * (Math.floor((r * CELLS) / n) * CELLS + Math.floor((c * CELLS) / n));
    out.set([cells[cell]!, cells[cell + 1]!, cells[cell + 2]!], 4 * t);
  }
  return out;
}
