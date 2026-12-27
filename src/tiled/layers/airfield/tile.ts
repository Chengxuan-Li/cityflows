import type { AirfieldLightKind } from '../../../render/airfield-lights';

/**
 * TASK-589 (docs/decisions/2026-12-26-airfield-far.md): what an `airfield` tile holds (build.ts
 * makes it, view.ts draws it): an airport's runways, taxiways and lights, light enough to load
 * with a pack's coarse levels and draw at every level of detail. A place's airfield is cut into
 * cells of `CELL_TILES` by `CELL_TILES` ground tiles, each runway, taxiway and light in the cell
 * of its middle (so an airport across two units' shards is cut cleanly, never twice), and a cell's
 * share is held by the ground tile at its corner. Positions are from that tile's corner, world
 * metres (x east, y up, z south).
 *
 * - `extra` (`AirfieldExtra`): the runways (each a centreline sampled every `SAMPLE_M` with the
 *   ground's height, its width and both ends' designators and thresholds), the light colours'
 *   slots and the day's timeline of them;
 * - set `lights`: `cs` Float32 x, y, z and the glow's size (metres across), `k` Uint8 the kind (an
 *   index into `LIGHT_KINDS`), `t` Uint8 the colour (sRGB bytes) in each slot, 3 a slot;
 * - set `taxiways`: `first` Uint32 each taxiway's first point, `w` Float32 its width;
 * - set `taxiPoints`: `p` Float32 x, y, z of the taxiways' centrelines, one after another.
 */

export const AIRFIELD = 'airfield';
export const AIRFIELD_FORMAT = 1;
/** A cell of the airfield's cut, ground tiles a side (z12 on the global grid: inside a shard). */
export const CELL_TILES = 4;
/** The runways' and taxiways' centrelines are sampled this often, with the ground's height. */
export const SAMPLE_M = 50;

export const LIGHT_KINDS: readonly AirfieldLightKind[] = [
  'runway-edge',
  'runway-centreline',
  'threshold',
  'runway-end',
  'approach',
  'papi',
  'taxiway-centreline',
  'taxiway-edge',
  'stop-bar',
  'intermediate-hold',
  'apron-flood',
];

export interface AirfieldRunway {
  ref: string;
  widthM: number;
  /** Its centreline from `ends[0]` to `ends[1]`: x, y, z a point, from the tile's corner. */
  points: number[];
  /** Each end's designator and its threshold's station from `ends[0]` along the centreline. */
  ends: [AirfieldRunwayEnd, AirfieldRunwayEnd];
}

export interface AirfieldRunwayEnd {
  designator: string;
  thresholdM: number;
}

export interface AirfieldExtra {
  runways: AirfieldRunway[];
  /** The lights' colour slots: the airport's runway configurations in its day, then `closed`
   * (no runway in use). */
  slots: string[];
  /** The slot from each time of the day (seconds since midnight), in order from 0. */
  timeline: [number, number][];
}

/** The slot in use at `timeS` (seconds since midnight) by a timeline. */
export function slotAt(timeline: readonly (readonly [number, number])[], timeS: number) {
  const t = ((timeS % 86_400) + 86_400) % 86_400;
  let slot = timeline[0]?.[1] ?? 0;
  for (const [from, s] of timeline) if (from <= t) slot = s;
  return slot;
}

/** A taxiway's points (x, y, z from the tile's corner) from a tile's sets. */
export function taxiwaysOf(
  taxiways: { first: ArrayLike<number>; w: ArrayLike<number> },
  points: ArrayLike<number>,
): { widthM: number; points: ArrayLike<number> }[] {
  const out: { widthM: number; points: ArrayLike<number> }[] = [];
  const n = taxiways.first.length;
  for (let i = 0; i < n; i++) {
    const from = taxiways.first[i]! * 3,
      to = i + 1 < n ? taxiways.first[i + 1]! * 3 : points.length;
    out.push({
      widthM: taxiways.w[i]!,
      points: Array.prototype.slice.call(points, from, to) as number[],
    });
  }
  return out;
}
