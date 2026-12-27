import { decodeTiled, encodeTiled } from '../../format';
import type { TrainCategory } from '../../../importers/gtfs/gtfs';

/**
 * TASK-578 (docs/decisions/2026-12-26-trains.md): the files the tiled view's trains are drawn
 * from, in the release's join (`join.trains`), and what the page answers from them.
 *
 * - `index.bin.gz` (kind `cityflows-trains-index`), the region's: the network's pieces (length,
 *   grade, tile), the trips' paths (runs of directed pieces), their calls and times, the lines and
 *   the boards' calls. Read once.
 * - `geo/<c>_<r>.bin.gz` (kind `cityflows-trains-geo`), one per tile of the geometry grid (z13 on
 *   the release's grid): its pieces' points, x and y from the tile's corner in 1/65535 of the tile,
 *   the rail top's height in centimetres over the tile's lowest. Read near the camera.
 *
 * A trip's path is runs: a run is a train running one way (a reversal at a terminus starts the
 * next), made of directed states (`2 * piece + 1` forwards along the piece's points, `2 * piece`
 * backwards), the first entered at `from` and the last left at `to`. A call is where the train's
 * head stands in its run, with its arrival and departure (seconds of the service day, past 86,400
 * for the night). Times are as the trains run: each call's dwell at least the category's.
 */

export const INDEX_KIND = 'cityflows-trains-index';
export const GEO_KIND = 'cityflows-trains-geo';
export const TRAINS_FORMAT = 1;

/** How each category is drawn and runs: its cars (count and pitch), acceleration (= braking),
 * top speed (m/s: ICE 300 km/h, the other long distance 200, RE and RB 160, S 140, U 80, tram 70;
 * TASK-592), dwell, and the variant (render3d/train-variants.ts). */
export const categoryRuns: Record<
  TrainCategory,
  { cars: number; pitchM: number; accel: number; topMps: number; dwellS: number; variant: string }
> = {
  ICE: { cars: 8, pitchM: 25, accel: 0.5, topMps: 300 / 3.6, dwellS: 90, variant: 'ice' },
  IC: { cars: 8, pitchM: 25, accel: 0.45, topMps: 200 / 3.6, dwellS: 90, variant: 'intercity' },
  EC: { cars: 8, pitchM: 25, accel: 0.45, topMps: 200 / 3.6, dwellS: 90, variant: 'intercity' },
  NJ: { cars: 9, pitchM: 25, accel: 0.4, topMps: 200 / 3.6, dwellS: 120, variant: 'intercity' },
  FLX: { cars: 6, pitchM: 25, accel: 0.45, topMps: 200 / 3.6, dwellS: 90, variant: 'intercity' },
  RE: { cars: 5, pitchM: 26, accel: 0.6, topMps: 160 / 3.6, dwellS: 40, variant: 'doubledeck' },
  RB: { cars: 4, pitchM: 26, accel: 0.7, topMps: 160 / 3.6, dwellS: 30, variant: 'doubledeck' },
  S: { cars: 6, pitchM: 22.5, accel: 0.9, topMps: 140 / 3.6, dwellS: 30, variant: 'sbahn' },
  U: { cars: 3, pitchM: 25, accel: 1.0, topMps: 80 / 3.6, dwellS: 25, variant: 'stadtbahn' },
  Tram: { cars: 4, pitchM: 9, accel: 1.1, topMps: 70 / 3.6, dwellS: 20, variant: 'tram' },
};
export const trainLengthM = (c: TrainCategory) => categoryRuns[c].cars * categoryRuns[c].pitchM;
/** A trip shows this long before its first departure and after its last arrival. */
export const STANDING_S = 60;
export const DAY_S = 86400;

/** Piece flags. */
export const TUNNEL = 1;
export const BRIDGE = 2;

export interface TrainsIndexMeta {
  format: number;
  /** The service day (YYYYMMDD) and the feeds it is from. */
  date: string;
  source: string;
  /** The geometry grid: its corner, side and tiles (key -> first piece and count). */
  origin: { x: number; y: number };
  tileM: number;
  tiles: Record<string, [number, number]>;
  categories: TrainCategory[];
  lines: string[];
  places: string[];
  /** Boards by their display's place (`boardKey`): header, and calls as [pattern, call]. */
  boards: Record<string, { header: string; calls: [number, number][] }>;
}

/** What the index holds, decoded. */
export interface TrainsIndex {
  meta: TrainsIndexMeta;
  pieceLength: Float32Array;
  pieceFlags: Uint8Array;
  /** Per pattern: its first run and call (into the run and call arrays), and counts. */
  patternRuns: Uint32Array;
  patternCalls: Uint32Array;
  /** Per run: its first state (into `states`) and count, the first state's entry and the last's
   * exit along their pieces. */
  runStates: Uint32Array;
  runFrom: Float32Array;
  runTo: Float32Array;
  states: Int32Array;
  /** Per call: the run it arrives by (within the pattern) and the head's place in it, the run it
   * leaves by (the next after a turn back) and the head's place there, and its stop's name. */
  callRun: Uint16Array;
  callAt: Float32Array;
  callLeaveRun: Uint16Array;
  callLeaveAt: Float32Array;
  callPlace: Uint32Array;
  /** Per trip: pattern, category, line, destination, and its first time (into `times`: arrival
   * and departure per call). Sorted by first time. */
  tripPattern: Uint32Array;
  tripCategory: Uint8Array;
  tripLine: Uint32Array;
  tripDest: Uint32Array;
  tripTimes: Uint32Array;
  times: Int32Array;
}

export const boardKey = (x: number, y: number) => `${x.toFixed(1)},${y.toFixed(1)}`;

/** Per array: the count before each item's own (a prefix sum with one more entry). */
const starts = (counts: readonly number[]) => {
  const out = new Uint32Array(counts.length + 1);
  for (let i = 0; i < counts.length; i++) out[i + 1] = out[i]! + counts[i]!;
  return out;
};

/** What the build gives to write the index. */
export interface TrainsIndexInput {
  meta: Omit<TrainsIndexMeta, 'format'>;
  pieces: { lengthM: number; flags: number }[];
  patterns: {
    runs: { states: number[]; from: number; to: number }[];
    calls: { run: number; at: number; leaveRun: number; leaveAt: number; place: number }[];
  }[];
  trips: {
    pattern: number;
    category: number;
    line: number;
    dest: number;
    times: number[];
  }[];
}

export function encodeIndex(input: TrainsIndexInput): Uint8Array {
  const runs = input.patterns.flatMap((p) => p.runs);
  const calls = input.patterns.flatMap((p) => p.calls);
  const trips = [...input.trips].sort((a, b) => a.times[0]! - b.times[0]!);
  return encodeTiled(
    INDEX_KIND,
    { ...input.meta, format: TRAINS_FORMAT },
    {
      pieceLength: Float32Array.from(input.pieces.map((p) => p.lengthM)),
      pieceFlags: Uint8Array.from(input.pieces.map((p) => p.flags)),
      patternRuns: starts(input.patterns.map((p) => p.runs.length)),
      patternCalls: starts(input.patterns.map((p) => p.calls.length)),
      runStates: starts(runs.map((r) => r.states.length)),
      runFrom: Float32Array.from(runs.map((r) => r.from)),
      runTo: Float32Array.from(runs.map((r) => r.to)),
      // Delta coded: neighbouring states are mostly neighbouring pieces.
      states: deltas(Int32Array.from(runs.flatMap((r) => r.states))),
      callRun: Uint16Array.from(calls.map((c) => c.run)),
      callAt: Float32Array.from(calls.map((c) => c.at)),
      callLeaveRun: Uint16Array.from(calls.map((c) => c.leaveRun)),
      callLeaveAt: Float32Array.from(calls.map((c) => c.leaveAt)),
      callPlace: Uint32Array.from(calls.map((c) => c.place)),
      tripPattern: Uint32Array.from(trips.map((t) => t.pattern)),
      tripCategory: Uint8Array.from(trips.map((t) => t.category)),
      tripLine: Uint32Array.from(trips.map((t) => t.line)),
      tripDest: Uint32Array.from(trips.map((t) => t.dest)),
      tripTimes: starts(trips.map((t) => t.times.length)),
      times: deltas(Int32Array.from(trips.flatMap((t) => t.times))),
    },
  );
}

function deltas(a: Int32Array) {
  const out = new Int32Array(a.length);
  for (let i = a.length - 1; i > 0; i--) out[i] = a[i]! - a[i - 1]!;
  if (a.length) out[0] = a[0]!;
  return out;
}
function undeltas(a: Int32Array) {
  const out = new Int32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (i ? out[i - 1]! : 0) + a[i]!;
  return out;
}

export function decodeIndex(bytes: Uint8Array): TrainsIndex {
  const file = decodeTiled<TrainsIndexMeta>(bytes);
  if (file.kind !== INDEX_KIND) throw new Error(`Not a trains index: ${file.kind}`);
  if (file.meta.format !== TRAINS_FORMAT)
    throw new Error(`Trains index format ${file.meta.format}, not ${TRAINS_FORMAT}`);
  const a = file.arrays as unknown as Omit<TrainsIndex, 'meta'>;
  return {
    meta: file.meta,
    pieceLength: a.pieceLength,
    pieceFlags: a.pieceFlags,
    patternRuns: a.patternRuns,
    patternCalls: a.patternCalls,
    runStates: a.runStates,
    runFrom: a.runFrom,
    runTo: a.runTo,
    states: undeltas(a.states),
    callRun: a.callRun,
    callAt: a.callAt,
    callLeaveRun: a.callLeaveRun,
    callLeaveAt: a.callLeaveAt,
    callPlace: a.callPlace,
    tripPattern: a.tripPattern,
    tripCategory: a.tripCategory,
    tripLine: a.tripLine,
    tripDest: a.tripDest,
    tripTimes: a.tripTimes,
    times: undeltas(a.times),
  };
}

/** A geometry tile's pieces: points as the page uses them (world x, z and height y). */
export interface GeoTile {
  key: string;
  first: number;
  /** Per piece (from `first`): its first point (into the point arrays); one more entry. */
  pointStart: Uint32Array;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  /** Per point, its distance along its piece. */
  along: Float32Array;
}

export interface GeoTileInput {
  key: string;
  corner: { x: number; y: number };
  size: number;
  first: number;
  pieces: { xs: number[]; ys: number[]; zs: number[] }[];
}

export function encodeGeo(input: GeoTileInput): Uint8Array {
  const xs = input.pieces.flatMap((p) => p.xs),
    ys = input.pieces.flatMap((p) => p.ys),
    zs = input.pieces.flatMap((p) => p.zs);
  const zMin = Math.floor(Math.min(...zs));
  const q = (v: number, from: number) =>
    Math.max(0, Math.min(65535, Math.round(((v - from) / input.size) * 65535)));
  return encodeTiled(
    GEO_KIND,
    { key: input.key, corner: input.corner, size: input.size, first: input.first, zMin },
    {
      pointStart: starts(input.pieces.map((p) => p.xs.length)),
      x: Uint16Array.from(xs.map((v) => q(v, input.corner.x))),
      y: Uint16Array.from(ys.map((v) => q(v, input.corner.y))),
      z: Uint16Array.from(
        zs.map((v) => Math.max(0, Math.min(65535, Math.round((v - zMin) * 100)))),
      ),
    },
  );
}

export function decodeGeo(bytes: Uint8Array): GeoTile {
  const file = decodeTiled<{
    key: string;
    corner: { x: number; y: number };
    size: number;
    first: number;
    zMin: number;
  }>(bytes);
  if (file.kind !== GEO_KIND) throw new Error(`Not a trains geometry tile: ${file.kind}`);
  const { corner, size, zMin } = file.meta;
  const a = file.arrays as unknown as Record<'x' | 'y' | 'z', Uint16Array> & {
    pointStart: Uint32Array;
  };
  const qx = a.x,
    qy = a.y,
    qz = a.z;
  const pointStart = a.pointStart;
  const n = qx.length;
  const x = new Float32Array(n),
    y = new Float32Array(n),
    z = new Float32Array(n),
    along = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = corner.x + (qx[i]! / 65535) * size;
    y[i] = corner.y + (qy[i]! / 65535) * size;
    z[i] = zMin + qz[i]! / 100;
  }
  for (let p = 0; p + 1 < pointStart.length; p++)
    for (let i = pointStart[p]! + 1; i < pointStart[p + 1]!; i++)
      along[i] = along[i - 1]! + Math.hypot(x[i]! - x[i - 1]!, y[i]! - y[i - 1]!);
  return { key: file.meta.key, first: file.meta.first, pointStart, x, y, z, along };
}

/** Distance run `tau` seconds after leaving, on a leg of `distance` metres taking `duration`:
 * accelerating at `accel` to a steady speed and braking at the same rate into the next call (a
 * triangle where the leg is too short for a steady speed at that rate). */
export function legDistance(distance: number, duration: number, accel: number, tau: number) {
  if (duration <= 0) return distance;
  const t = Math.max(0, Math.min(duration, tau));
  let a = accel;
  const disc = a * a * duration * duration - 4 * a * distance;
  let v: number;
  if (disc < 0) {
    a = (4 * distance) / (duration * duration);
    v = (a * duration) / 2;
  } else v = (a * duration - Math.sqrt(disc)) / 2;
  const up = v / a;
  if (t < up) return 0.5 * a * t * t;
  if (t <= duration - up) return 0.5 * a * up * up + v * (t - up);
  const left = duration - t;
  return distance - 0.5 * a * left * left;
}
