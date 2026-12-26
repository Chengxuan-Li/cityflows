import type { Vec2 } from '../../../geo/vec2';
import {
  bridgePose,
  bridgeProgress,
  JetBridgeStates,
  type BridgePose,
  type BridgeTransition,
  type JetBridge,
} from '../../../render/apron';
import type { AircraftPose } from '../../../render/types';
import { aircraftTypes } from '../../../schema/aircraft';
import { aircraftStates } from '../../../sim/aircraft';
import { decodeTiled, encodeTiled } from '../../format';
import type { AircraftTrack } from './format';

/**
 * TASK-586 (docs/decisions/2026-12-26-fra-jet-bridges.md): the airport's jet bridges in the
 * replay, one file for the day (`airport/bridges.bin.gz`, the tiled format, kind
 * `cityflows-tiled-airport-bridges`), named in the manifest (format 2, `bridges`). It holds the
 * bridges' layout (the app's `apronLayout` on the day's compiled airside) and, per bridge, its
 * transitions: from which progress (0 parked, 1 docked), towards which end, since when, and the
 * cab's pose at the door it docks or last docked at. The page reads a bridge's pose at any time
 * from its last transition as the app's `JetBridgeStates` does (`bridgeProgress`, `bridgePose`).
 *
 * The transitions are a pure function of the day's aircraft keyframes and the layout
 * (`dockBridges`): the app's `JetBridgeStates` run on the parked aircraft at every time one
 * parks, becomes ready for pushback or leaves its stand, each matched to the bridged stand its
 * nose stands at.
 *
 * Arrays (positions in centimetres from `meta.origin`, world x east and y south; angles radians
 * x 10^4; heights centimetres above the apron):
 * - per bridge (`meta.bridges`' order): `b:x`, `b:y` Int32 the rotunda; `b:seg` Int32 a tunnel's
 *   length; `b:rx`, `b:ry` Int32, `b:rf` Int16, `b:rh` Int16 the parked cab (centre, facing,
 *   floor);
 * - the fixed links' points, the bridges' in turn (`meta.bridges[].link` each): `l:x`, `l:y` Int32;
 * - the transitions, the bridges' in turn (`meta.bridges[].events` each), in time order: `e:t`
 *   Int32 deciseconds since midnight; `e:p` Uint16 the progress it starts from x 65535; `e:g`
 *   Uint8 the end it moves towards (0 parked, 1 docked); `e:d` Uint8 whether it has a door;
 *   `e:x`, `e:y` Int32, `e:f` Int16, `e:h` Int16 the docked cab (centre, facing, floor).
 */

export const BRIDGES_KIND = 'cityflows-tiled-airport-bridges';
export const BRIDGES_FORMAT = 1;
export const BRIDGES_FILE = 'bridges.bin.gz';

/** A bridge as the replay draws it: the layout's, without what only the docking reads. */
export type ReplayBridge = Pick<JetBridge, 'stand' | 'rotunda' | 'link' | 'segmentM' | 'rest'>;

export interface AirportBridges {
  bridges: ReplayBridge[];
  /** Each bridge's transitions in time order. */
  events: BridgeTransition[][];
}

interface BridgesMeta {
  format: number;
  origin: { x: number; y: number };
  bridges: { stand: string | null; link: number; events: number }[];
}

const DAY_S = 86_400;
/** A parked aircraft is offered to the bridges if it stays parked this long, s: the sim parks an
 * aircraft it tows off for a second or two, and the bridge would twitch. */
const MIN_PARKED_S = 60;
/** How far a parked aircraft's nose may stand from a stand's point to be at that stand, m. */
const NOSE_M = 3;

const lengthOf = new Map(aircraftTypes.map((t) => [t.id, t.lengthM]));
const PARKED = aircraftStates.indexOf('parked');
const READY = aircraftStates.indexOf('ready-for-pushback');

/** What `dockBridges` reports of the day. */
export interface DockingFigures {
  /** Times the bridges were updated (an aircraft parked, became ready or left). */
  updates: number;
  /** Times an aircraft parked, and those at a bridged stand. */
  stays: number;
  bridgedStays: number;
  /** Times a bridge started to dock, and the bridges that did. */
  dockings: number;
  bridgesUsed: number;
  /** Most bridges docked or moving at once. */
  peakDocked: number;
}

/**
 * The bridges' transitions over the day, from the aircraft's keyframes (whole tracks, the day's
 * hours joined) and the layout: `standPoints` holds each bridged stand's point (where a parked
 * aircraft's nose stands, the compiled stand's `pos`). The app's `JetBridgeStates` is updated at
 * every time an aircraft parks, becomes ready for pushback or leaves the stand, with the aircraft
 * at a stand then; a bridge docks over 45 s from the time its aircraft parks and retracts in 4 s
 * from the time it becomes ready (before its pushback: the sim prepares 5 to 10 s). Unlike the
 * app's live snapshots, the replay knows how long each aircraft stays: one parked under a minute
 * (towed off at once) is not offered to the bridges.
 */
export function dockBridges(
  bridges: readonly JetBridge[],
  standPoints: ReadonlyMap<string, Vec2>,
  tracks: readonly AircraftTrack[],
): { events: BridgeTransition[][]; figures: DockingFigures } {
  const bridged = [...standPoints].filter(([id]) => bridges.some((b) => b.stand === id));
  /** The bridged stand whose point a parked aircraft's nose stands at, or null. */
  const standAt = (x: number, y: number, heading: number, typeId: string) => {
    const half = (lengthOf.get(typeId) ?? 40) / 2;
    const nx = x + Math.cos(heading) * half,
      ny = y + Math.sin(heading) * half;
    let best: string | null = null,
      d = NOSE_M;
    for (const [id, p] of bridged) {
      const e = Math.hypot(p.x - nx, p.y - ny);
      if (e < d) [best, d] = [id, e];
    }
    return best;
  };
  // Each aircraft's stays at a stand: a run of keyframes parked or ready, from its first to the
  // next keyframe in another state (or the track's end).
  interface Stay {
    pose: AircraftPose;
    fromS: number;
    toS: number;
  }
  const stays: Stay[] = [];
  let staysAll = 0;
  const times = new Set<number>([0]);
  for (const track of tracks) {
    const keys = track.keys;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]!;
      if (k.state !== PARKED && k.state !== READY) continue;
      while (i + 1 < keys.length && keys[i + 1]!.state === k.state) i++;
      // A track that ends parked at the day's end stays; one that ends earlier leaves.
      const lastT = keys[i]!.t;
      const end = keys[i + 1]?.t ?? (lastT >= DAY_S - 1 ? Infinity : lastT + 1e-3);
      if (k.state === PARKED) staysAll++;
      times.add(k.t);
      if (end < Infinity) times.add(end);
      // A stop too short to board (an arrival pushed back and towed off at once) docks nothing.
      if (k.state === PARKED && end - k.t < MIN_PARKED_S) continue;
      const stand = standAt(k.x, k.y, k.heading, track.type);
      if (!stand) continue;
      const pose = {
        id: track.id,
        registration: track.reg,
        typeId: track.type,
        x: k.x,
        y: k.y,
        heading: k.heading,
        state: aircraftStates[k.state]!,
        stand,
        ...(k.state === READY ? { pushbackReadySinceS: k.t } : {}),
      } as AircraftPose;
      stays.push({ pose, fromS: k.t, toS: end });
    }
  }
  stays.sort((a, b) => a.fromS - b.fromS);
  const states = new JetBridgeStates(bridges);
  const events: BridgeTransition[][] = bridges.map(() => []);
  const sorted = [...times].sort((a, b) => a - b);
  let peakDocked = 0;
  let from = 0;
  const active: Stay[] = [];
  for (const t of sorted) {
    while (from < stays.length && stays[from]!.fromS <= t) active.push(stays[from++]!);
    for (let i = active.length - 1; i >= 0; i--) if (active[i]!.toS <= t) active.splice(i, 1);
    states.update(
      active.map((s) => s.pose),
      t,
    );
    for (let i = 0; i < bridges.length; i++) {
      const now = states.transition(i);
      const last = events[i]!.at(-1);
      if (
        last &&
        last.target === now.target &&
        last.changedS === now.changedS &&
        last.from === now.from &&
        sameDock(last.dock, now.dock)
      )
        continue;
      // A bridge that never moved needs no transition: parked is the default.
      if (!last && now.target === 0 && now.from === 0) continue;
      events[i]!.push({ ...now, dock: now.dock && { ...now.dock, cab: { ...now.dock.cab } } });
    }
    const counts = states.counts(t);
    peakDocked = Math.max(peakDocked, counts.docked + counts.moving);
  }
  const bridgedIds = new Set(bridges.map((b) => b.stand));
  return {
    events,
    figures: {
      updates: sorted.length,
      stays: staysAll,
      bridgedStays: stays.filter((s) => s.pose.state === 'parked' && bridgedIds.has(s.pose.stand))
        .length,
      dockings: events.reduce((n, list) => n + list.filter((e) => e.target === 1).length, 0),
      bridgesUsed: events.filter((list) => list.some((e) => e.target === 1)).length,
      peakDocked,
    },
  };
}

function sameDock(a: BridgePose | null, b: BridgePose | null) {
  if (!a || !b) return a === b;
  return (
    Math.abs(a.cab.x - b.cab.x) < 0.005 &&
    Math.abs(a.cab.y - b.cab.y) < 0.005 &&
    Math.abs(a.facing - b.facing) < 1e-4 &&
    Math.abs(a.floorM - b.floorM) < 0.005
  );
}

/** A bridge's cab at `timeS`, from its transitions (in time order), as `JetBridgeStates.poseAt`. */
export function bridgePoseAt(
  bridge: ReplayBridge,
  events: readonly BridgeTransition[],
  timeS: number,
): BridgePose {
  let lo = 0,
    hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid]!.changedS <= timeS) lo = mid + 1;
    else hi = mid;
  }
  const last = events[lo - 1];
  if (!last) return bridge.rest;
  return bridgePose(bridge.rest, last.dock, bridgeProgress(last, timeS));
}

/** A bridge's progress at `timeS` (0 parked, 1 docked). */
export function bridgeProgressAt(events: readonly BridgeTransition[], timeS: number) {
  let last: BridgeTransition | undefined;
  for (const e of events) {
    if (e.changedS > timeS) break;
    last = e;
  }
  return last ? bridgeProgress(last, timeS) : 0;
}

const RAD = 10_000;
const cm = (v: number) => Math.round(v * 100);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** The bridges' file (before gzip). */
export function encodeBridges(
  origin: { x: number; y: number },
  bridges: readonly ReplayBridge[],
  events: readonly (readonly BridgeTransition[])[],
): Uint8Array {
  const n = bridges.length;
  const links = bridges.reduce((s, b) => s + (b.link?.length ?? 0), 0);
  const ne = events.reduce((s, list) => s + list.length, 0);
  const b = {
    x: new Int32Array(n),
    y: new Int32Array(n),
    seg: new Int32Array(n),
    rx: new Int32Array(n),
    ry: new Int32Array(n),
    rf: new Int16Array(n),
    rh: new Int16Array(n),
  };
  const l = { x: new Int32Array(links), y: new Int32Array(links) };
  const e = {
    t: new Int32Array(ne),
    p: new Uint16Array(ne),
    g: new Uint8Array(ne),
    d: new Uint8Array(ne),
    x: new Int32Array(ne),
    y: new Int32Array(ne),
    f: new Int16Array(ne),
    h: new Int16Array(ne),
  };
  let li = 0,
    ei = 0;
  bridges.forEach((bridge, i) => {
    b.x[i] = cm(bridge.rotunda.x - origin.x);
    b.y[i] = cm(bridge.rotunda.y - origin.y);
    b.seg[i] = cm(bridge.segmentM);
    b.rx[i] = cm(bridge.rest.cab.x - origin.x);
    b.ry[i] = cm(bridge.rest.cab.y - origin.y);
    b.rf[i] = Math.round(wrap(bridge.rest.facing) * RAD);
    b.rh[i] = cm(bridge.rest.floorM);
    for (const p of bridge.link ?? []) {
      l.x[li] = cm(p.x - origin.x);
      l.y[li++] = cm(p.y - origin.y);
    }
    for (const ev of events[i]!) {
      e.t[ei] = Math.round(ev.changedS * 10);
      e.p[ei] = Math.round(Math.max(0, Math.min(1, ev.from)) * 65535);
      e.g[ei] = ev.target;
      if (ev.dock) {
        e.d[ei] = 1;
        e.x[ei] = cm(ev.dock.cab.x - origin.x);
        e.y[ei] = cm(ev.dock.cab.y - origin.y);
        e.f[ei] = Math.round(wrap(ev.dock.facing) * RAD);
        e.h[ei] = cm(ev.dock.floorM);
      }
      ei++;
    }
  });
  const meta: BridgesMeta = {
    format: BRIDGES_FORMAT,
    origin,
    bridges: bridges.map((bridge, i) => ({
      stand: bridge.stand,
      link: bridge.link?.length ?? 0,
      events: events[i]!.length,
    })),
  };
  const arrays = {
    ...Object.fromEntries(Object.entries(b).map(([k, a]) => [`b:${k}`, a])),
    ...Object.fromEntries(Object.entries(l).map(([k, a]) => [`l:${k}`, a])),
    ...Object.fromEntries(Object.entries(e).map(([k, a]) => [`e:${k}`, a])),
  };
  return encodeTiled(BRIDGES_KIND, meta, arrays);
}

/** The bridges' file `bytes` (after gunzip), decoded. */
export function decodeBridges(bytes: Uint8Array): AirportBridges {
  const { kind, meta, arrays } = decodeTiled<BridgesMeta>(bytes);
  if (kind !== BRIDGES_KIND) throw new Error(`Not a bridges file: ${kind}`);
  if (meta.format !== BRIDGES_FORMAT)
    throw new Error(`Bridges format ${meta.format}; this reader reads ${BRIDGES_FORMAT}`);
  const { origin } = meta;
  const A = (name: string) => arrays[name]!;
  const px = (v: number) => origin.x + v / 100,
    py = (v: number) => origin.y + v / 100;
  let li = 0,
    ei = 0;
  const bridges: ReplayBridge[] = [];
  const events: BridgeTransition[][] = [];
  meta.bridges.forEach(({ stand, link, events: count }, i) => {
    const points: Vec2[] = [];
    for (let k = 0; k < link; k++, li++)
      points.push({ x: px(A('l:x')[li]!), y: py(A('l:y')[li]!) });
    bridges.push({
      stand,
      rotunda: { x: px(A('b:x')[i]!), y: py(A('b:y')[i]!) },
      link: link ? points : null,
      segmentM: A('b:seg')[i]! / 100,
      rest: {
        cab: { x: px(A('b:rx')[i]!), y: py(A('b:ry')[i]!) },
        facing: A('b:rf')[i]! / RAD,
        floorM: A('b:rh')[i]! / 100,
      },
    });
    const list: BridgeTransition[] = [];
    for (let k = 0; k < count; k++, ei++)
      list.push({
        changedS: A('e:t')[ei]! / 10,
        from: A('e:p')[ei]! / 65535,
        target: A('e:g')[ei]! ? 1 : 0,
        dock: A('e:d')[ei]!
          ? {
              cab: { x: px(A('e:x')[ei]!), y: py(A('e:y')[ei]!) },
              facing: A('e:f')[ei]! / RAD,
              floorM: A('e:h')[ei]! / 100,
            }
          : null,
      });
    events.push(list);
  });
  return { bridges, events };
}
