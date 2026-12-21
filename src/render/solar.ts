import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';
import { solarPhase, solarRows } from './land-cover';

/**
 * Ground solar's panel tables (src/importers/osm/solar.ts): where each table of a park or a mapped
 * array stands, on the rows its ground pattern draws (render3d/land-cover.ts's `panels`), for the
 * 3D view's tables near the camera (render3d/solar.ts). Rows run along the area's equator-facing
 * axis (`solarRows`), `SOLAR_PITCH_M` apart; along a row, tables of `SOLAR_TABLE_M` on a lattice
 * of `SOLAR_LATTICE_M`, in the same phase as the pattern (across the rows, the area's own:
 * `solarRows`, which centres the bands across the outline). A table stands where the pattern
 * draws its band, up to the outline, and off what `clear` blocks (roads, buildings, water,
 * tracks); where an outline or an obstacle cuts one, a shorter table stands. The ground pattern
 * has no margin, so neither have the tables: a fence's strip would need both (not drawn yet).
 */

export const SOLAR_PITCH_M = 9;
/** A table's depth across its row, on the ground: 4 m of panels at 25°. */
export const SOLAR_DEPTH_M = 4 * Math.cos((25 * Math.PI) / 180);
export const SOLAR_TABLE_M = 20;
export const SOLAR_LATTICE_M = 20.6;
/** The shortest table, m: a row's tables reach its band's ends. */
export const SOLAR_SHORTEST_M = 2;
/** The band a table stands on starts at each multiple of the pitch past its area's phase
 * (`solarPhase`); its middle is this share of the pitch in. */
const BAND_MIDDLE = SOLAR_DEPTH_M / 2 / SOLAR_PITCH_M;
/** The clearance a table's footing needs round each point along it, m: half its depth and a
 * little. */
const CLEAR_M = 2.1;

/** The tables, each its middle (x, y), its row's axis (radians, as `coverAxis`), its length (m)
 * and its facing: +1 its low edge toward +v across the row (the south, in the local frame whose y
 * points south), -1 toward -v. */
export interface SolarTables {
  count: number;
  x: Float64Array;
  y: Float64Array;
  axis: Float32Array;
  lengthM: Float32Array;
  facing: Int8Array;
}

/** The crossings of the line at `v` with the edges (u0, v0, u1, v1 each), sorted: inside between
 * each pair. */
function crossings(edges: Float64Array, n: number, v: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < n; k += 4) {
    const v0 = edges[k + 1]!,
      v1 = edges[k + 3]!;
    if (v0 > v === v1 > v) continue;
    out.push(edges[k]! + ((v - v0) / (v1 - v0)) * (edges[k + 2]! - edges[k]!));
  }
  return out.sort((a, b) => a - b);
}

/** The intersection of two sorted interval lists (pairs). */
function intersect(a: number[], b: number[]): number[] {
  const out: number[] = [];
  let i = 0,
    j = 0;
  while (i + 1 < a.length && j + 1 < b.length) {
    const from = Math.max(a[i]!, b[j]!),
      to = Math.min(a[i + 1]!, b[j + 1]!);
    if (from < to) out.push(from, to);
    if (a[i + 1]! < b[j + 1]!) i += 2;
    else j += 2;
  }
  return out;
}

/**
 * The panel tables of a place's ground solar. `clear(p, radius)` says whether a circle is free of
 * obstacles (render/vegetation.ts's clearance); `south` is +1 north of the equator, where the
 * panels' low edge faces +y, and -1 south of it.
 */
export function solarTables(
  features: readonly ContextFeature[],
  clear: (p: Vec2, radius: number) => boolean,
  south: 1 | -1,
): SolarTables {
  const xs: number[] = [],
    ys: number[] = [],
    axes: number[] = [],
    lengths: number[] = [],
    facings: number[] = [];
  for (const f of features) {
    if (f.kind !== 'area' || f.class !== 'landuse') continue;
    // A park whose arrays are mapped (`solar:grounds`) stands no tables, a floating park none yet.
    if (f.sub !== 'solar' && f.sub !== 'solar:array') continue;
    const { axis, steps: start } = solarRows(f);
    const phase = solarPhase(start);
    // The low edge toward the equator: an axis past 90° (`equatorAxis` gives 150° to 180°) turns
    // the table's frame round.
    const facing = south * (Math.cos(axis) >= 0 ? 1 : -1);
    const c = Math.cos(axis),
      s = Math.sin(axis);
    // Every edge in (u, v): along and across the rows, the pattern's frame.
    let n = 0;
    for (const ring of f.rings) n += 4 * ring.length;
    const edges = new Float64Array(n);
    let e = 0,
      vMin = Infinity,
      vMax = -Infinity;
    for (const ring of f.rings)
      for (let k = 0; k + 1 < ring.length; k++) {
        const a = ring[k]!,
          b = ring[k + 1]!;
        edges[e++] = c * a.x + s * a.y;
        edges[e++] = -s * a.x + c * a.y;
        edges[e++] = c * b.x + s * b.y;
        edges[e++] = -s * b.x + c * b.y;
        vMin = Math.min(vMin, edges[e - 3]!);
        vMax = Math.max(vMax, edges[e - 3]!);
      }
    for (
      let row = Math.floor((vMin - phase) / SOLAR_PITCH_M);
      row <= Math.ceil((vMax - phase) / SOLAR_PITCH_M);
      row++
    ) {
      const v = phase + (row + BAND_MIDDLE) * SOLAR_PITCH_M;
      // The table's middle half inside the outline: where the outline cuts its band slantwise, the
      // table reaches over by up to a quarter of its depth, rather than leave the band bare.
      const side = SOLAR_DEPTH_M / 4;
      const inside = intersect(
        intersect(crossings(edges, e, v - side), crossings(edges, e, v)),
        crossings(edges, e, v + side),
      );
      for (let k = 0; k + 1 < inside.length; k += 2) {
        const from = inside[k]!,
          to = inside[k + 1]!;
        if (to - from < SOLAR_SHORTEST_M) continue;
        // The lattice's cells: a table from 0.6 m into each to its end.
        const gap = SOLAR_LATTICE_M - SOLAR_TABLE_M;
        for (let cell = Math.floor(from / SOLAR_LATTICE_M); cell * SOLAR_LATTICE_M < to; cell++) {
          const a = Math.max(from, cell * SOLAR_LATTICE_M + gap),
            b = Math.min(to, (cell + 1) * SOLAR_LATTICE_M);
          if (b - a < SOLAR_SHORTEST_M) continue;
          // Samples along it, about 2 m apart: each clear run of them is a table.
          const steps = Math.ceil((b - a) / 2);
          let start = -1;
          for (let i = 0; i <= steps + 1; i++) {
            const u = a + ((b - a) * i) / steps;
            if (i <= steps && clear({ x: c * u - s * v, y: s * u + c * v }, CLEAR_M)) {
              if (start < 0) start = i;
              continue;
            }
            if (start < 0) continue;
            const u0 = a + ((b - a) * start) / steps,
              u1 = a + ((b - a) * (i - 1)) / steps;
            start = -1;
            if (u1 - u0 < SOLAR_SHORTEST_M - 1e-9) continue;
            const um = (u0 + u1) / 2;
            xs.push(c * um - s * v);
            ys.push(s * um + c * v);
            axes.push(axis);
            lengths.push(u1 - u0);
            facings.push(facing);
          }
        }
      }
    }
  }
  const count = xs.length;
  return {
    count,
    x: Float64Array.from(xs),
    y: Float64Array.from(ys),
    axis: Float32Array.from(axes),
    lengthM: Float32Array.from(lengths),
    facing: Int8Array.from(facings),
  };
}
