import { decodeTiled, encodeTiled, type TiledFile } from '../../format';

/**
 * TASK-579 (docs/decisions/2026-12-26-fra-aircraft.md): the airport's day as the tiled page replays
 * it, one file an hour (`airport/<hh>.bin.gz`, the tiled format, kind `cityflows-tiled-airport`)
 * and a manifest (`airport/manifest.json`). A file holds every track that is seen in its hour,
 * with its keyframes in the hour and the one either side of it, so a pose at any time of the hour
 * is read from that file alone. Keyframes are the samples (every simulated second) that a straight
 * blend between their neighbours could not stand in for (`KeyframeRecorder`).
 *
 * Arrays, per kind (`a:` aircraft, `v:` ground vehicles and their baggage carts), each track's
 * keyframes in a run, in the order of `meta.aircraft` / `meta.vehicles`; the time, position,
 * height and heading as deltas from the track's previous keyframe in the file (its first as is):
 * - `t` Int32: deciseconds since the day's midnight;
 * - `x`, `y` Int32: centimetres from `meta.origin` (world x east, y south);
 * - `h` Int32 (aircraft): decimetres above the airfield;
 * - `hd` Int16: heading, radians x 10^4 (the delta wrapped to the short way round);
 * - `p`, `r`, `s` Int16 (aircraft): pitch, roll, nose-wheel steering, radians x 10^4;
 * - `g` Uint8 (aircraft): the gear's extension x 255;
 * - `v` Uint16: speed, cm/s;
 * - `st` Uint8 (aircraft): the state (`aircraftStates`' index); `f` Uint8: flags (`FLAG`);
 * - `at` Int32 (vehicles): the aircraft a tug pushes or tows, or -1.
 * State, flags and `at` hold from their keyframe to the next.
 */

export const AIRPORT_KIND = 'cityflows-tiled-airport';
/** The hour files' format (and a manifest's without the bridges). */
export const AIRPORT_FORMAT = 1;
/** TASK-586: a manifest that names the jet bridges' file (`bridges`, bridges.ts); its hour files
 * are format 1 as before, so a reader of format 1 hours reads them. */
export const AIRPORT_MANIFEST_FORMAT = 2;
export const HOUR_DS = 36_000;

export const FLAG = { engines: 1, onRunway: 2, airborne: 4, gearDown: 8 } as const;

/** One aircraft sample or keyframe (world metres, radians, seconds). */
export interface AircraftKey {
  t: number;
  x: number;
  y: number;
  h: number;
  heading: number;
  pitch: number;
  roll: number;
  steering: number;
  gear: number;
  speed: number;
  state: number;
  flags: number;
}

/** One ground vehicle (or baggage cart) sample or keyframe. */
export interface VehicleKey {
  t: number;
  x: number;
  y: number;
  heading: number;
  speed: number;
  attached: number;
}

export interface AircraftTrack {
  id: number;
  type: string;
  reg: string;
  keys: AircraftKey[];
}

export interface VehicleTrack {
  id: number;
  /** A ground vehicle kind (sim/ground-vehicles.ts), or `cart`. */
  kind: string;
  /** A cart's tractor (its vehicle id) and place behind it (0 nearest); -1 for a vehicle. */
  parent: number;
  slot: number;
  keys: VehicleKey[];
}

export interface AirportHourMeta {
  format: number;
  hour: number;
  origin: { x: number; y: number };
  aircraft: { id: number; type: string; reg: string; keys: number }[];
  vehicles: { id: number; kind: string; parent: number; slot: number; keys: number }[];
}

/** The day's manifest. */
export interface AirportManifest {
  kind: typeof AIRPORT_KIND;
  format: number;
  icao: string;
  /** Where the positions are measured from: the middle of the first runway, where the page
   * reads the airfield's elevation the heights are above. */
  origin: { x: number; y: number };
  /** The hours that have a file, with its gzip size. */
  hours: Record<string, { bytes: number; aircraft: number; vehicles: number }>;
  /** What the day ran: its schedule, completions, delays (bench/fra-flight-day.ts). */
  run: AircraftManifestRun;
  /** TASK-586 (format 2): the jet bridges' layout and docking (bridges.ts), a file in the folder;
   * absent before (the bridges then stay in the tiles' airport layer, parked). */
  bridges?: AirportManifestBridges;
}

/** The manifest's entry for the jet bridges' file (bench/fra-jet-bridges.ts). */
export interface AirportManifestBridges {
  file: string;
  format: number;
  bytes: number;
  sha256: string;
  bridges: number;
  /** What the docking found (bridges.ts `DockingFigures`). */
  figures: Record<string, number>;
}

/** The run's figures, as the bench reports them. */
export type AircraftManifestRun = Record<string, unknown>;

const RAD = 10_000;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clampI16 = (v: number) => Math.max(-32768, Math.min(32767, Math.round(v)));

/** The keyframes of `keys` that a file of hour `hour` holds: those in the hour and the one either
 * side; empty when the track is not seen in the hour. */
export function keysInHour<K extends { t: number }>(keys: readonly K[], hour: number): K[] {
  const start = hour * 3600,
    end = start + 3600;
  if (!keys.length || keys[0]!.t >= end || keys.at(-1)!.t < start) return [];
  let lo = 0;
  while (lo + 1 < keys.length && keys[lo + 1]!.t <= start) lo++;
  let hi = keys.length - 1;
  while (hi - 1 >= 0 && keys[hi - 1]!.t >= end) hi--;
  return keys.slice(lo, hi + 1);
}

/** Hour `hour`'s file (before gzip), or null when no track is seen in it. */
export function encodeHour(
  hour: number,
  origin: { x: number; y: number },
  aircraft: readonly AircraftTrack[],
  vehicles: readonly VehicleTrack[],
): Uint8Array | null {
  const air = aircraft.flatMap((track) => {
    const keys = keysInHour(track.keys, hour);
    return keys.length ? [{ track, keys }] : [];
  });
  const ground = vehicles.flatMap((track) => {
    const keys = keysInHour(track.keys, hour);
    return keys.length ? [{ track, keys }] : [];
  });
  if (!air.length && !ground.length) return null;
  const na = air.reduce((n, { keys }) => n + keys.length, 0);
  const nv = ground.reduce((n, { keys }) => n + keys.length, 0);
  const a = {
    t: new Int32Array(na),
    x: new Int32Array(na),
    y: new Int32Array(na),
    h: new Int32Array(na),
    hd: new Int16Array(na),
    p: new Int16Array(na),
    r: new Int16Array(na),
    s: new Int16Array(na),
    g: new Uint8Array(na),
    v: new Uint16Array(na),
    st: new Uint8Array(na),
    f: new Uint8Array(na),
  };
  let i = 0;
  for (const { keys } of air) {
    let pt = 0,
      px = 0,
      py = 0,
      ph = 0,
      phd = 0;
    for (const k of keys) {
      const t = Math.round(k.t * 10),
        x = Math.round((k.x - origin.x) * 100),
        y = Math.round((k.y - origin.y) * 100),
        h = Math.round(k.h * 10),
        hd = Math.round(wrap(k.heading) * RAD);
      a.t[i] = t - pt;
      a.x[i] = x - px;
      a.y[i] = y - py;
      a.h[i] = h - ph;
      a.hd[i] = clampI16(Math.round(wrap((hd - phd) / RAD) * RAD));
      a.p[i] = clampI16(k.pitch * RAD);
      a.r[i] = clampI16(k.roll * RAD);
      a.s[i] = clampI16(k.steering * RAD);
      a.g[i] = Math.round(Math.max(0, Math.min(1, k.gear)) * 255);
      a.v[i] = Math.min(65535, Math.round(k.speed * 100));
      a.st[i] = k.state;
      a.f[i] = k.flags;
      [pt, px, py, ph, phd] = [t, x, y, h, hd];
      i++;
    }
  }
  const v = {
    t: new Int32Array(nv),
    x: new Int32Array(nv),
    y: new Int32Array(nv),
    hd: new Int16Array(nv),
    v: new Uint16Array(nv),
    at: new Int32Array(nv),
  };
  i = 0;
  for (const { keys } of ground) {
    let pt = 0,
      px = 0,
      py = 0,
      phd = 0;
    for (const k of keys) {
      const t = Math.round(k.t * 10),
        x = Math.round((k.x - origin.x) * 100),
        y = Math.round((k.y - origin.y) * 100),
        hd = Math.round(wrap(k.heading) * RAD);
      v.t[i] = t - pt;
      v.x[i] = x - px;
      v.y[i] = y - py;
      v.hd[i] = clampI16(Math.round(wrap((hd - phd) / RAD) * RAD));
      v.v[i] = Math.min(65535, Math.round(k.speed * 100));
      v.at[i] = k.attached;
      [pt, px, py, phd] = [t, x, y, hd];
      i++;
    }
  }
  const meta: AirportHourMeta = {
    format: AIRPORT_FORMAT,
    hour,
    origin,
    aircraft: air.map(({ track: { id, type, reg }, keys }) => ({
      id,
      type,
      reg,
      keys: keys.length,
    })),
    vehicles: ground.map(({ track: { id, kind, parent, slot }, keys }) => ({
      id,
      kind,
      parent,
      slot,
      keys: keys.length,
    })),
  };
  const arrays = {
    ...Object.fromEntries(Object.entries(a).map(([k, arr]) => [`a:${k}`, arr])),
    ...Object.fromEntries(Object.entries(v).map(([k, arr]) => [`v:${k}`, arr])),
  };
  return encodeTiled(AIRPORT_KIND, meta, arrays);
}

/** A decoded hour: its tracks with their keyframes (world metres, seconds, radians). */
export interface AirportHour {
  hour: number;
  aircraft: AircraftTrack[];
  vehicles: VehicleTrack[];
}

/** Hour file `bytes` (after gunzip), decoded. */
export function decodeHour(bytes: Uint8Array): AirportHour {
  const file: TiledFile<AirportHourMeta> = decodeTiled<AirportHourMeta>(bytes);
  if (file.kind !== AIRPORT_KIND) throw new Error(`Not an airport file: ${file.kind}`);
  const { meta, arrays } = file;
  if (meta.format !== AIRPORT_FORMAT)
    throw new Error(`Airport format ${meta.format}; this reader reads ${AIRPORT_FORMAT}`);
  const { origin } = meta;
  const A = (name: string) => arrays[`a:${name}`]!;
  const V = (name: string) => arrays[`v:${name}`]!;
  let i = 0;
  const aircraft = meta.aircraft.map(({ id, type, reg, keys: n }): AircraftTrack => {
    const keys: AircraftKey[] = [];
    let t = 0,
      x = 0,
      y = 0,
      h = 0,
      hd = 0;
    for (let k = 0; k < n; k++, i++) {
      t += A('t')[i]!;
      x += A('x')[i]!;
      y += A('y')[i]!;
      h += A('h')[i]!;
      hd += A('hd')[i]!;
      keys.push({
        t: t / 10,
        x: origin.x + x / 100,
        y: origin.y + y / 100,
        h: h / 10,
        heading: wrap(hd / RAD),
        pitch: A('p')[i]! / RAD,
        roll: A('r')[i]! / RAD,
        steering: A('s')[i]! / RAD,
        gear: A('g')[i]! / 255,
        speed: A('v')[i]! / 100,
        state: A('st')[i]!,
        flags: A('f')[i]!,
      });
    }
    return { id, type, reg, keys };
  });
  i = 0;
  const vehicles = meta.vehicles.map(({ id, kind, parent, slot, keys: n }): VehicleTrack => {
    const keys: VehicleKey[] = [];
    let t = 0,
      x = 0,
      y = 0,
      hd = 0;
    for (let k = 0; k < n; k++, i++) {
      t += V('t')[i]!;
      x += V('x')[i]!;
      y += V('y')[i]!;
      hd += V('hd')[i]!;
      keys.push({
        t: t / 10,
        x: origin.x + x / 100,
        y: origin.y + y / 100,
        heading: wrap(hd / RAD),
        speed: V('v')[i]! / 100,
        attached: V('at')[i]!,
      });
    }
    return { id, kind, parent, slot, keys };
  });
  return { hour: meta.hour, aircraft, vehicles };
}

/** The keyframe at or before `t` (its index), with the blend towards the next; null outside the
 * track's keyframes. */
function bracket(keys: readonly { t: number }[], t: number) {
  if (!keys.length || t < keys[0]!.t || t > keys.at(-1)!.t) return null;
  let lo = 0,
    hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid]!.t <= t) lo = mid;
    else hi = mid;
  }
  if (keys[hi]!.t <= t) lo = hi;
  const a = keys[lo]!,
    b = keys[Math.min(lo + 1, keys.length - 1)]!;
  return { at: lo, u: b.t > a.t ? (t - a.t) / (b.t - a.t) : 0 };
}

const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const turn = (a: number, b: number, u: number) => wrap(a + wrap(b - a) * u);

/** An aircraft's pose at `t`, blended between its keyframes (the state and flags of the one at or
 * before `t`); null before its first keyframe or after its last. */
export function aircraftAt(keys: readonly AircraftKey[], t: number): AircraftKey | null {
  const b = bracket(keys, t);
  if (!b) return null;
  const k = keys[b.at]!,
    n = keys[Math.min(b.at + 1, keys.length - 1)]!,
    u = b.u;
  return {
    t,
    x: lerp(k.x, n.x, u),
    y: lerp(k.y, n.y, u),
    h: lerp(k.h, n.h, u),
    heading: turn(k.heading, n.heading, u),
    pitch: lerp(k.pitch, n.pitch, u),
    roll: lerp(k.roll, n.roll, u),
    steering: lerp(k.steering, n.steering, u),
    gear: lerp(k.gear, n.gear, u),
    speed: lerp(k.speed, n.speed, u),
    state: k.state,
    flags: k.flags,
  };
}

/** A ground vehicle's pose at `t`, as `aircraftAt`. */
export function vehicleAt(keys: readonly VehicleKey[], t: number): VehicleKey | null {
  const b = bracket(keys, t);
  if (!b) return null;
  const k = keys[b.at]!,
    n = keys[Math.min(b.at + 1, keys.length - 1)]!,
    u = b.u;
  return {
    t,
    x: lerp(k.x, n.x, u),
    y: lerp(k.y, n.y, u),
    heading: turn(k.heading, n.heading, u),
    speed: lerp(k.speed, n.speed, u),
    attached: k.attached,
  };
}

/** How far a key may stray from the straight blend of the keyframes either side of it. */
export interface Tolerance {
  positionM: number;
  heightM?: number;
  headingRad: number;
  /** Pitch, roll, steering (aircraft). */
  attitudeRad?: number;
  gear?: number;
  speedMps: number;
}

/**
 * Keyframes from samples in time order, for one track: a sample is kept when the blend from the
 * last keyframe to the newest sample would miss a sample between them by more than `tolerance`,
 * when its state, flags or `attached` change (the samples either side), and at least every
 * `maxSpanS`. `finish` keeps the last sample.
 */
export class KeyframeRecorder<K extends AircraftKey | VehicleKey> {
  readonly keys: K[] = [];
  private pending: K[] = [];
  /** Whether every pending sample is the last keyframe's pose. */
  private still = true;

  private readonly tolerance: Tolerance;
  private readonly maxSpanS: number;

  constructor(tolerance: Tolerance, maxSpanS = 600) {
    this.tolerance = tolerance;
    this.maxSpanS = maxSpanS;
  }

  private discrete(a: K, b: K) {
    return 'state' in a
      ? a.state === (b as AircraftKey).state && a.flags === (b as AircraftKey).flags
      : a.attached === (b as VehicleKey).attached;
  }

  private same(a: K, b: K) {
    if (a.x !== b.x || a.y !== b.y || a.heading !== b.heading || a.speed !== b.speed) return false;
    if (!('state' in a)) return true;
    const c = b as AircraftKey;
    return (
      a.h === c.h &&
      a.pitch === c.pitch &&
      a.roll === c.roll &&
      a.steering === c.steering &&
      a.gear === c.gear
    );
  }

  /** Whether `mid` is within the tolerance of the blend from `a` to `b` at its time. */
  private fits(a: K, b: K, mid: K) {
    const u = (mid.t - a.t) / (b.t - a.t);
    const tol = this.tolerance;
    const dx = lerp(a.x, b.x, u) - mid.x,
      dy = lerp(a.y, b.y, u) - mid.y;
    if (dx * dx + dy * dy > tol.positionM ** 2) return false;
    if (Math.abs(wrap(turn(a.heading, b.heading, u) - mid.heading)) > tol.headingRad) return false;
    if (Math.abs(lerp(a.speed, b.speed, u) - mid.speed) > tol.speedMps) return false;
    if (!('state' in a)) return true;
    const p = a as AircraftKey,
      q = b as AircraftKey,
      m = mid as AircraftKey;
    const att = tol.attitudeRad ?? Infinity;
    return (
      Math.abs(lerp(p.h, q.h, u) - m.h) <= (tol.heightM ?? Infinity) &&
      Math.abs(lerp(p.pitch, q.pitch, u) - m.pitch) <= att &&
      Math.abs(lerp(p.roll, q.roll, u) - m.roll) <= att &&
      Math.abs(lerp(p.steering, q.steering, u) - m.steering) <= att * 4 &&
      Math.abs(lerp(p.gear, q.gear, u) - m.gear) <= (tol.gear ?? Infinity)
    );
  }

  private keep(key: K) {
    this.keys.push(key);
    const at = this.pending.indexOf(key);
    this.pending = this.pending.slice(at + 1);
    this.still = this.pending.every((p) => this.same(key, p));
  }

  add(sample: K) {
    const last = this.keys.at(-1);
    if (!last) {
      this.keys.push(sample);
      return;
    }
    const before = this.pending.at(-1) ?? last;
    if (!this.discrete(before, sample)) {
      if (before !== last) this.keep(before);
      this.keys.push(sample);
      this.pending = [];
      this.still = true;
      return;
    }
    if (sample.t - last.t > this.maxSpanS && before !== last) this.keep(before);
    const anchor = this.keys.at(-1)!;
    if (this.still && this.same(anchor, sample)) {
      this.pending.push(sample);
      return;
    }
    // Where the blend to this sample misses one between, the sample before it is kept.
    if (this.pending.some((mid) => !this.fits(anchor, sample, mid)))
      this.keep(this.pending.at(-1)!);
    this.pending.push(sample);
    this.still = this.still && this.same(this.keys.at(-1)!, sample);
  }

  finish() {
    const last = this.pending.at(-1);
    if (last) this.keep(last);
    return this.keys;
  }
}
