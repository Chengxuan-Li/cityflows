import { aircraftStates, type AircraftState } from '../../../sim/aircraft';
import type { AircraftKey } from './format';

/**
 * TASK-711: what the FRA replay's files say of an aircraft's flight, for its label. The hour files
 * (format 1) keep each aircraft's id, type, registration and its keyframes (time, position, heading,
 * state), not its flight, stand or runway; the replay knows the hour's whole track, so these are
 * read from the track around the clock:
 * - whether it is on its arrival or its departure: by its state, and for a taxi or a hold by the
 *   state it had before (a landing, a pushback) or will have next (a take-off, its stand: parked,
 *   or ready for pushback as the sim's turnaround begins); TASK-719: a pushback, or the wait for
 *   one, that ends in a tow is a positioning move, on no flight;
 * - its runway: the airfield's runway (`airfieldRunways`, from the airfield tiles) whose centreline
 *   it rolls along or whose extended centreline it flies along, or, taxiing out or holding, the one
 *   its take-off roll uses later in the file. None where nothing fits: the label leaves it out.
 */

/** A runway of the airfield tiles: its centreline's ends (world x east, y south) and the
 * designators of the ends it starts from (`ends[0]` at `a`). */
export interface ReplayRunway {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  widthM: number;
  ends: [string, string];
}

/** The runways of the airfield tiles loaded so far, by runway and position (`airfield/view.ts`
 * adds each as its tile comes). */
export const replayRunways = new Map<string, ReplayRunway>();

const state = (name: AircraftState) => aircraftStates.indexOf(name);
const S = {
  approach: state('approach'),
  flare: state('flare'),
  landingRoll: state('landing-roll'),
  goAround: state('go-around'),
  taxi: state('taxi'),
  holding: state('holding'),
  lineUp: state('line-up'),
  takeoffRoll: state('takeoff-roll'),
  rotation: state('rotation'),
  climb: state('climb'),
  parked: state('parked'),
  ready: state('ready-for-pushback'),
  pushback: state('pushback'),
  tow: state('tow'),
};
const arriving = new Set([S.approach, S.flare, S.landingRoll, S.goAround]);
const departing = new Set([
  S.lineUp,
  S.takeoffRoll,
  S.rotation,
  S.climb,
  S.parked,
  S.ready,
  S.pushback,
]);

/** The index of the last keyframe at or before `t` (0 before the first). */
export function keyIndex(keys: readonly { t: number }[], t: number) {
  let lo = 0,
    hi = keys.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (keys[mid]!.t <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The flight an aircraft is on at keyframe `i` of its track, or undefined where it is on none
 * (a tow) or the file cannot say. */
export function movementAt(
  keys: readonly AircraftKey[],
  i: number,
): 'arrival' | 'departure' | undefined {
  const st = keys[i]!.state;
  if (st === S.tow) return undefined;
  if (arriving.has(st)) return 'arrival';
  if (st === S.ready || st === S.pushback)
    for (let j = i + 1; j < keys.length; j++) {
      const s = keys[j]!.state;
      if (s === S.ready || s === S.pushback) continue;
      if (s === S.tow) return undefined;
      break;
    }
  if (departing.has(st)) return 'departure';
  // A taxi or a hold: by what came before it, else by what follows.
  for (let j = i - 1; j >= 0; j--) {
    const s = keys[j]!.state;
    if (s === S.taxi || s === S.holding) continue;
    if (arriving.has(s)) return 'arrival';
    if (s === S.pushback || s === S.parked || s === S.ready) return 'departure';
    break;
  }
  for (let j = i + 1; j < keys.length; j++) {
    const s = keys[j]!.state;
    if (s === S.taxi || s === S.holding) continue;
    if (s === S.lineUp || s === S.takeoffRoll) return 'departure';
    if (s === S.parked || s === S.ready || s === S.pushback) return 'arrival';
    break;
  }
  return undefined;
}

/** On a runway's centreline (rolling) or its extended centreline (flying), heading along it: the
 * designator of the end it runs from, or null. `air`: away from the runway too, up to 20 km. */
export function runwayAlong(
  runways: Iterable<ReplayRunway>,
  x: number,
  y: number,
  heading: number,
  air: boolean,
): string | null {
  const hx = Math.cos(heading),
    hy = Math.sin(heading);
  let best: string | null = null,
    bestOff = Infinity;
  for (const r of runways) {
    const dx = r.bx - r.ax,
      dy = r.by - r.ay;
    const length = Math.hypot(dx, dy);
    if (length < 1) continue;
    const ux = dx / length,
      uy = dy / length;
    const along = (x - r.ax) * ux + (y - r.ay) * uy;
    const off = Math.abs((x - r.ax) * uy - (y - r.ay) * ux);
    const align = hx * ux + hy * uy;
    // Within 12 degrees of the centreline's direction either way.
    if (Math.abs(align) < Math.cos((12 * Math.PI) / 180)) continue;
    const onRunway = along >= -50 && along <= length + 50 && off <= Math.max(r.widthM, 45);
    const onLine = air && along >= -20_000 && along <= length + 20_000 && off <= 400;
    if (!onRunway && !onLine) continue;
    if (off < bestOff) {
      bestOff = off;
      best = align > 0 ? r.ends[0] : r.ends[1];
    }
  }
  return best;
}

/** The runway of an aircraft at keyframe `i` (its pose now at `x`, `y`, `heading`), where it is
 * known: rolling or flying along one, or, for a departure on the ground before its roll, the one
 * its roll uses later in the file. */
export function runwayAt(
  runways: readonly ReplayRunway[],
  keys: readonly AircraftKey[],
  i: number,
  pose: { x: number; y: number; heading: number },
  movement: 'arrival' | 'departure' | undefined,
): string | null {
  if (!runways.length) return null;
  const st = keys[i]!.state;
  if (
    st === S.approach ||
    st === S.flare ||
    st === S.landingRoll ||
    st === S.goAround ||
    st === S.lineUp ||
    st === S.takeoffRoll ||
    st === S.rotation ||
    st === S.climb
  ) {
    const air = st === S.approach || st === S.goAround || st === S.climb || st === S.flare;
    const now = runwayAlong(runways, pose.x, pose.y, pose.heading, air);
    if (now || st !== S.approach) return now;
  }
  if (movement === 'departure' && (st === S.taxi || st === S.holding || st === S.lineUp)) {
    for (let j = i + 1; j < keys.length; j++) {
      const k = keys[j]!;
      if (k.state === S.takeoffRoll || k.state === S.rotation)
        return runwayAlong(runways, k.x, k.y, k.heading, false);
    }
    return null;
  }
  if (st === S.approach)
    for (let j = i + 1; j < keys.length; j++) {
      const k = keys[j]!;
      if (k.state === S.flare || k.state === S.landingRoll)
        return runwayAlong(runways, k.x, k.y, k.heading, true);
      if (k.state === S.goAround) break;
    }
  return null;
}
