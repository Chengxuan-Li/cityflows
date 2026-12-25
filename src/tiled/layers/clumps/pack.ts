import { groundOver, type Packed } from '../vegetation/pack';

/**
 * Large regions: the far tier's tree clumps (layer `vegetation-far`, docs/decisions/
 * 2026-12-20-large-regions-plan.md "Far tier: tree clumps"), shared by the pack step that derives
 * them (build.ts, bench/tiles-far-derive.ts) and the view (view.ts).
 *
 * A far (z14) tile's clumps are one instance set `clumps`, a clump a record:
 * - `q` its middle, x and z from the tile's corner in 65,535ths of the tile (Uint16);
 * - `g` the ground under it over the terrain's heights (Int8, vegetation/pack.ts `groundByte`);
 * - `s` its half axes across the ground, the long one first, in quarter metres (Uint8);
 * - `t` the long axis's turn from x, in 256ths of a half turn (Uint8);
 * - `h` its top over the ground and its depth, in quarter metres (Uint8);
 * - `n` the share of its crowns that are conifers', in 255ths (Uint8).
 */

export const CLUMPS_LAYER = 'vegetation-far';
/** Bumped whenever the clumps a pack step derives from the same trees change (the step derives a
 * pack again when its archive's `derived.version` differs). */
export const CLUMPS_VERSION = 2;
export const QUARTER = 0.25;

export interface Clump {
  x: number;
  z: number;
  /** Ground over the terrain, metres. */
  ground: number;
  /** Half axes, metres (a ≥ b), and the long axis's turn from x, radians. */
  a: number;
  b: number;
  turn: number;
  /** Top over the ground and the depth down from it, metres. */
  top: number;
  depth: number;
  /** Conifer share, 0 to 1. */
  needle: number;
}

/** A tile's clumps as stored (positions from its corner `origin`, side `sizeM`). */
export function unpackClumps(set: Packed, origin: { x: number; z: number }, sizeM: number) {
  const q = set.q!.array,
    g = set.g!.array,
    s = set.s!.array,
    t = set.t!.array,
    h = set.h!.array,
    n = set.n!.array;
  const out: Clump[] = [];
  const step = sizeM / 65535;
  for (let i = 0; i < t.length; i++)
    out.push({
      x: origin.x + q[i * 2]! * step,
      z: origin.z + q[i * 2 + 1]! * step,
      ground: groundOver(g[i]!),
      a: s[i * 2]! * QUARTER,
      b: s[i * 2 + 1]! * QUARTER,
      turn: (t[i]! / 256) * Math.PI,
      top: h[i * 2]! * QUARTER,
      depth: h[i * 2 + 1]! * QUARTER,
      needle: n[i]! / 255,
    });
  return out;
}
