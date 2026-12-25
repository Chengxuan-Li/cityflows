import { residentialSurface } from '../render3d/context';
import { landCoverKeys } from '../render/land-cover';
import { COVER_SURFACE } from '../render3d/land-cover';
import { CELLS } from './coarse';

/**
 * Large regions: a coarse tile's picture of its ground (coarse.ts `CoarseTile.ground`), what the
 * detailed levels draw there seen from straight above: the ground's classes in their colours
 * (the `ground-raster` layer's), the water's surface (`water-far`), the far layer's roads in
 * theirs and its buildings' roofs in the style's roof colours (`far`), each over the one before.
 * `GROUND_TEX` texels a side, each the mean of `SUB` by `SUB` points; a texel none of them covers
 * (a rail cutting, past the ground) takes its neighbours' colour, else its cell's (`cells`). The
 * join paints the z13 tiles from the packs' tiles (bench/tiles-pack.ts `joinCoarse`) and takes them
 * down for z12 and on to z8 (`shrinkGround`). Colours are linear while painted, sRGB bytes after; the
 * alpha is the texel's share of water (the view draws water by the angle it is seen at: it
 * mirrors the sky far off, as the water layer's surface does).
 */

export const GROUND_TEX = 256;
const SUB = 4;
/** The ground's colours against the detailed levels' raster ground as the model city draws it
 * (its lawns, land cover colours and patterns, grain, ground cover and shade) at 0.12 px a metre,
 * where the coarse levels meet it: gains in linear light on the classes' colours (the raster's
 * table), for the land cover by kind (woods and scrub, fields, the grassy kinds, the rest: its
 * surface from `COVER_SURFACE`), residential land (lawns and gardens) and the other ground; on the
 * far roads' colours; and the roofs' colours, flat and pitched (the far buildings' as drawn, their
 * walls' edges and outlines with them). Fitted by least squares on straight-down pictures of the
 * same views drawn both ways (Frankfurt, the Main-Taunus suburbs, the Wetterau's fields, Niederrad
 * and the Stadtwald: 8 px blocks, the light taken from the coarse picture as drawn), in six rounds:
 * the blocks' error from 28 to 10 of 255 (docs/decisions/2026-12-20-large-regions-plan.md). The
 * far layer has few pitched faces: theirs keeps the map palette's ratio to the flat roof's. The
 * water's colour as the water layer draws it there. */
const FOREST_GAIN = [0.393, 0.445, 0.123] as const;
const FARMLAND_GAIN = [0.657, 0.664, 0.438] as const;
const GRASSY_GAIN = [0.605, 0.637, 0.366] as const;
const COVER_GAIN = [0.619, 0.655, 0.471] as const;
const RESIDENTIAL_GAIN = [0.221, 0.384, 0.112] as const;
const GROUND_GAIN = [0.479, 0.519, 0.417] as const;
export const ROAD_GAIN = [0.725, 0.761, 0.503] as const;
export const ROOF_SEEN = { flat: [0.354, 0.365, 0.295], pitched: [0.329, 0.266, 0.189] } as const;
/** A land cover kind's gain, by its place in `landCoverKeys`: woods and scrub, fields, the grassy
 * kinds (lawns, meadows, orchards, allotments, cemeteries, golf), the rest. */
const coverGain = (k: number) => {
  const key = landCoverKeys[k] ?? '';
  if (/^(forest|scrub)/.test(key)) return FOREST_GAIN;
  if (/^farmland/.test(key)) return FARMLAND_GAIN;
  if (
    /^(park|garden|grass|village_green|recreation_ground|pitch|playground|flowerbed|greenfield|animal_keeping|meadow|orchard|vineyard|plant_nursery|allotments|cemetery|wetland:wet_meadow|golf)/.test(
      key,
    )
  )
    return GRASSY_GAIN;
  return COVER_GAIN;
};
export const WATER_SEEN = 0x5f6468;

/** Triangles on the ground, their positions (x, y, z) from `origin`. */
export interface GroundTriangles {
  origin: { x: number; z: number };
  positions: ArrayLike<number>;
  index: ArrayLike<number>;
  /** Each vertex's colour, linear 0 to 1 (three a vertex), or one colour for all. */
  colours: ArrayLike<number> | readonly [number, number, number];
  /** The water's surface: its texels' share of it is kept (the picture's alpha). */
  water?: boolean;
  /** Only the faces turned up at least this much (a roof, not a wall), each in the colour of its
   * slope: flat at or above `flat` (the style's flat roof), else pitched. */
  roofs?: { up: number; flat: number; flatColour: readonly number[]; pitched: readonly number[] };
}

/** A ground-raster tile's classes over its square (raster-format.ts). */
export interface GroundClasses {
  origin: { x: number; z: number };
  sizeM: number;
  n: number;
  classes: ArrayLike<number>;
  /** Six numbers a class from 1, its colour first (linear, 0 to 255). */
  table: readonly number[];
  stride: number;
}

/** Linear light as an sRGB byte, to a multiple of 4 (a third less to gzip, below what shows). */
const srgb = (v: number) =>
  Math.min(
    252,
    (Math.round(
      255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(Math.max(0, v), 1 / 2.4) - 0.055),
    ) +
      2) &
      ~3,
  );
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});
/** An sRGB hex colour as linear numbers. */
export const linearOf = (hex: number) =>
  [LINEAR[(hex >> 16) & 255]!, LINEAR[(hex >> 8) & 255]!, LINEAR[hex & 255]!] as const;

/** The picture of the square of side `size` from `corner`, `cells` its tile's cells (CELLS² RGBA,
 * sRGB) for what nothing covers: GROUND_TEX² RGBA, sRGB and the water's share. */
export function paintGround(
  corner: { x: number; z: number },
  size: number,
  cells: Uint8Array,
  rasters: readonly GroundClasses[],
  layers: readonly GroundTriangles[][],
): Uint8Array {
  const side = GROUND_TEX * SUB;
  const step = size / side;
  const colour = new Float32Array(side * side * 3);
  const set = new Uint8Array(side * side);
  /** Points the water covers (and nothing over it). */
  const wet = new Uint8Array(side * side);
  // The classes: each point the mean of the pixels in its square (a path a metre wide is a faint
  // line, not a dotted one), if at least half of them are ground.
  const sums = new Float32Array(side * side * 3);
  const ground = new Uint16Array(side * side),
    all = new Uint16Array(side * side);
  for (const r of rasters) {
    const m = r.sizeM / r.n;
    // Each class's colour, by its gain.
    const lin = new Float32Array((r.table.length / r.stride + 1) * 3);
    for (let k = 1, t = 0; t < r.table.length; k++, t += r.stride) {
      const surface = r.table[t + 3]!;
      const gain =
        surface >= COVER_SURFACE
          ? coverGain(surface - COVER_SURFACE)
          : surface === 1 || surface === 2
            ? GRASSY_GAIN
            : surface === residentialSurface
              ? RESIDENTIAL_GAIN
              : GROUND_GAIN;
      for (let ch = 0; ch < 3; ch++) lin[3 * k + ch] = (r.table[t + ch]! / 255) * gain[ch]!;
    }
    const cols = Int32Array.from({ length: r.n }, (_, i) => {
      const col = Math.floor((r.origin.x + (i + 0.5) * m - corner.x) / step);
      return col < 0 || col >= side ? -1 : col;
    });
    for (let j = 0; j < r.n; j++) {
      const row = Math.floor((r.origin.z + (j + 0.5) * m - corner.z) / step);
      if (row < 0 || row >= side) continue;
      const first = j * r.n;
      for (let i = 0; i < r.n; i++) {
        const col = cols[i]!;
        if (col < 0) continue;
        const at = row * side + col,
          k = r.classes[first + i]!;
        all[at]!++;
        if (!k) continue;
        ground[at]!++;
        sums[3 * at] = sums[3 * at]! + lin[3 * k]!;
        sums[3 * at + 1] = sums[3 * at + 1]! + lin[3 * k + 1]!;
        sums[3 * at + 2] = sums[3 * at + 2]! + lin[3 * k + 2]!;
      }
    }
  }
  for (let at = 0; at < side * side; at++) {
    const g = ground[at]!;
    if (!g || 2 * g < all[at]!) continue;
    for (let ch = 0; ch < 3; ch++) colour[3 * at + ch] = sums[3 * at + ch]! / g;
    set[at] = 1;
  }
  // The triangles, layer by layer, each point inside one taking its colour.
  for (const layer of layers)
    for (const tri of layer) {
      const p = tri.positions,
        ix = tri.index;
      const shared = tri.colours.length === 3;
      for (let t = 0; t + 2 < ix.length; t += 3) {
        const a = ix[t]!,
          b = ix[t + 1]!,
          c = ix[t + 2]!;
        const ax = p[3 * a]! + tri.origin.x - corner.x,
          az = p[3 * a + 2]! + tri.origin.z - corner.z,
          bx = p[3 * b]! + tri.origin.x - corner.x,
          bz = p[3 * b + 2]! + tri.origin.z - corner.z,
          cx = p[3 * c]! + tri.origin.x - corner.x,
          cz = p[3 * c + 2]! + tri.origin.z - corner.z;
        let red: number, green: number, blue: number;
        if (tri.roofs) {
          // The face's normal: up is y.
          const ux = bx - ax,
            uy = p[3 * b + 1]! - p[3 * a + 1]!,
            uz = bz - az,
            vx = cx - ax,
            vy = p[3 * c + 1]! - p[3 * a + 1]!,
            vz = cz - az;
          const nx = uy * vz - uz * vy,
            ny = uz * vx - ux * vz,
            nz = ux * vy - uy * vx;
          const up = Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1);
          if (up < tri.roofs.up) continue;
          const roof = up >= tri.roofs.flat ? tri.roofs.flatColour : tri.roofs.pitched;
          [red, green, blue] = [roof[0]!, roof[1]!, roof[2]!];
        } else if (shared) [red, green, blue] = [tri.colours[0]!, tri.colours[1]!, tri.colours[2]!];
        else {
          const k = tri.colours;
          red = (k[3 * a]! + k[3 * b]! + k[3 * c]!) / 3;
          green = (k[3 * a + 1]! + k[3 * b + 1]! + k[3 * c + 1]!) / 3;
          blue = (k[3 * a + 2]! + k[3 * b + 2]! + k[3 * c + 2]!) / 3;
        }
        const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
        if (!area) continue;
        const c0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) / step - 0.5)),
          c1 = Math.min(side - 1, Math.floor(Math.max(ax, bx, cx) / step - 0.5)),
          r0 = Math.max(0, Math.ceil(Math.min(az, bz, cz) / step - 0.5)),
          r1 = Math.min(side - 1, Math.floor(Math.max(az, bz, cz) / step - 0.5));
        for (let row = r0; row <= r1; row++) {
          const z = (row + 0.5) * step;
          for (let col = c0; col <= c1; col++) {
            const x = (col + 0.5) * step;
            const w0 = ((bx - x) * (cz - z) - (bz - z) * (cx - x)) / area,
              w1 = ((cx - x) * (az - z) - (cz - z) * (ax - x)) / area,
              w2 = 1 - w0 - w1;
            if (w0 < 0 || w1 < 0 || w2 < 0) continue;
            const at = row * side + col;
            colour[3 * at] = red;
            colour[3 * at + 1] = green;
            colour[3 * at + 2] = blue;
            set[at] = 1;
            wet[at] = tri.water ? 1 : 0;
          }
        }
      }
    }
  // Each texel the mean of its points that are covered.
  const n = GROUND_TEX;
  const mean = new Float32Array(n * n * 3);
  const have = new Uint8Array(n * n);
  const water = new Uint8Array(n * n);
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      let red = 0,
        green = 0,
        blue = 0,
        k = 0,
        w = 0;
      for (let sr = 0; sr < SUB; sr++)
        for (let sc = 0; sc < SUB; sc++) {
          const at = (r * SUB + sr) * side + c * SUB + sc;
          if (!set[at]) continue;
          w += wet[at]!;
          red += colour[3 * at]!;
          green += colour[3 * at + 1]!;
          blue += colour[3 * at + 2]!;
          k++;
        }
      if (!k) continue;
      const t = r * n + c;
      mean.set([red / k, green / k, blue / k], 3 * t);
      have[t] = 1;
      water[t] = Math.round((255 * w) / (SUB * SUB));
    }
  // What nothing covers: its covered neighbours' mean, a few texels out; then its cell's colour.
  for (let pass = 0; pass < 3; pass++) {
    const next = have.slice();
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) {
        const t = r * n + c;
        if (have[t]) continue;
        let red = 0,
          green = 0,
          blue = 0,
          wet = 0,
          k = 0;
        for (let dr = -1; dr <= 1; dr++)
          for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr,
              cc = c + dc;
            if (rr < 0 || cc < 0 || rr >= n || cc >= n || !have[rr * n + cc]) continue;
            const u = rr * n + cc;
            red += mean[3 * u]!;
            green += mean[3 * u + 1]!;
            blue += mean[3 * u + 2]!;
            wet += water[u]!;
            k++;
          }
        if (!k) continue;
        mean.set([red / k, green / k, blue / k], 3 * t);
        water[t] = Math.round(wet / k);
        next[t] = 1;
      }
    have.set(next);
  }
  const out = new Uint8Array(n * n * 4);
  for (let t = 0; t < n * n; t++) {
    out[4 * t + 3] = water[t]!;
    if (have[t]) {
      for (let ch = 0; ch < 3; ch++) out[4 * t + ch] = srgb(mean[3 * t + ch]!);
      continue;
    }
    const r = Math.floor(t / n),
      c = t % n;
    const cell = 4 * (Math.floor((r * CELLS) / n) * CELLS + Math.floor((c * CELLS) / n));
    out.set([cells[cell]!, cells[cell + 1]!, cells[cell + 2]!], 4 * t);
  }
  return out;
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
