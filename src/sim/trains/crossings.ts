import type { CompiledCity } from '../../network';
import type { RailGraph } from '../../network/rail';
import { trainDefaults, type TrainRoute } from '../../network/trains';
import type { createVehicleProfiles } from '../vehicle';
import { signalDefaults } from './layout';
import { speedSquaredAt, timeAtPath, type Motion } from './motion';

type Facility = NonNullable<RailGraph['facilities']>[number];

/** TASK-349: a route's passes over a facility, each closing it on its own. The route positions
 * its train covers on the facility's rail spans (half its length either side), joined where
 * they overlap: one pass. A route that crosses again after turning back at a terminal (Zurich's
 * trams over Flughafenstrasse, 306 s apart) made one event of both passes before, so the
 * crossing stayed closed between them and, with a tram every few minutes, never opened. */
export function crossingPasses(rail: RailGraph, route: TrainRoute, facility: Facility) {
  const half = trainDefaults[route.kind].lengthM / 2;
  const covered: [number, number][] = [];
  for (const span of facility.railSpans ?? [])
    for (const section of route.sections) {
      if (section.track !== span.track) continue;
      const track = rail.tracks[span.track]!;
      covered.push([
        section.startM + (section.forward ? span.fromM : track.lengthM - span.toM) - half,
        section.startM + (section.forward ? span.toM : track.lengthM - span.fromM) + half,
      ]);
    }
  covered.sort((a, b) => a[0] - b[0]);
  const joined: [number, number][] = [];
  for (const [from, to] of covered) {
    const last = joined.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  return joined;
}

/** Enough warning for the fastest legal road approach, including long-vehicle clearance. */
export function crossingWarningS(
  city: CompiledCity,
  facility: Facility,
  profiles: ReturnType<typeof createVehicleProfiles>,
) {
  const speed = Math.max(
    0,
    ...city.lanes
      .filter((l) => facility.stops?.some((s) => s.lane === l.idx))
      .map((l) => l.speedLimitMps),
  );
  return Math.max(12, speed / Math.min(...profiles.map((p) => p.idm.bMps2)) + 6);
}

/** One pass of a route's trains over a crossing, along the path (`motion.ts`). */
export interface PathPass {
  facility: number;
  /** The nose enters at `fromM`, the tail leaves at `toM`. */
  fromM: number;
  toM: number;
  /** Where the nose stands while road vehicles hold the crossing. */
  standM: number;
  /** The last pass claimed with this one, and how far the nose must then be able to go: off the
   * crossing, or to the next stop. A train standing on a crossing would wait for cars that wait
   * behind those it holds back there; so it stands on one only at a stop. */
  chainEnd: number;
  clearM: number;
  /** The road closes when a train at its fastest is this near in time: the warning, and no later
   * than the train claims the crossing with the road closed. */
  leadS: number;
}

/** A crossing warns this long before it closes. */
export const WARN_S = 3;

/** A route's passes in order; a crossing left and entered again under one train is one pass. */
export function pathPasses(
  rail: RailGraph,
  route: TrainRoute,
  motion: Motion,
  warningsS: readonly number[],
  dtS: number,
): PathPass[] {
  const { halfM, turnM, startM, stops } = motion;
  const found: { facility: number; fromM: number; toM: number }[] = [];
  (rail.facilities ?? []).forEach(({ railSpans }, facility) => {
    const spans: [number, number][] = [];
    const use = (fromM: number, toM: number) => {
      if (turnM === Infinity) spans.push([fromM, toM]);
      // Under the train at the buffer: from the way in to the way out (as `trainLayout`).
      else if (toM > turnM - halfM) spans.push([fromM, 2 * turnM - fromM]);
      else spans.push([fromM, toM], [2 * turnM - toM, 2 * turnM - fromM]);
    };
    for (const span of railSpans ?? [])
      for (const s of route.sections) {
        if (s.track !== span.track) continue;
        const { lengthM } = rail.tracks[span.track]!;
        use(
          s.startM + (s.forward ? span.fromM : lengthM - span.toM),
          s.startM + (s.forward ? span.toM : lengthM - span.fromM),
        );
      }
    spans.sort((a, b) => a[0] - b[0]);
    let last: (typeof found)[number] | undefined;
    for (const [fromM, toM] of spans)
      if (last && fromM <= last.toM + 2 * halfM) last.toM = Math.max(last.toM, toM);
      else found.push((last = { facility, fromM, toM }));
  });
  found.sort((a, b) => a.fromM - b.fromM || a.facility - b.facility);
  const passes = found.map((pass, k): PathPass => {
    let standM = pass.fromM - signalDefaults.standM;
    for (const stop of stops) {
      const nose = stop.atM + halfM;
      if (nose > standM && nose <= pass.fromM + 1e-6) standM = nose;
    }
    return { ...pass, standM, chainEnd: k, clearM: 0, leadS: warningsS[pass.facility]! + dtS };
  });
  const speed = (atM: number) => Math.sqrt(speedSquaredAt(motion, atM));
  for (let first = 0, next: number; first < passes.length; first = next) {
    let clearM = -Infinity;
    for (next = first; next < passes.length; next++) {
      if (next > first && passes[next]!.standM >= clearM) break;
      const { fromM, toM } = passes[next]!;
      const stop = stops.find((s) => s.atM + halfM > fromM + 1e-6);
      const stopM = stop ? stop.atM + halfM : Infinity;
      clearM = Math.max(clearM, Math.min(toM + 2 * halfM, stopM));
    }
    // Where an on-time train claims the chain: braking from there it stands before the first.
    const { standM } = passes[first]!;
    const stop = stops.findLast((s) => s.atM + halfM <= standM + 1e-6);
    let low = stop?.atM ?? startM,
      high = Math.max(low, standM - halfM);
    const claims = (atM: number) =>
      atM + halfM + speed(atM) * dtS + speed(atM) ** 2 / (2 * motion.accelerationMps2) >= standM;
    if (!claims(low))
      for (let i = 0; i < 40; i++) {
        const mid = (low + high) / 2;
        if (claims(mid)) high = mid;
        else low = mid;
      }
    const claimS = timeAtPath(motion, low) + (low === stop?.atM ? stop.dwellS : 0);
    for (let k = first; k < next; k++) {
      const pass = passes[k]!;
      pass.chainEnd = next - 1;
      pass.clearM = clearM;
      const enterS = timeAtPath(motion, Math.max(startM, pass.fromM - halfM));
      pass.leadS = Math.max(pass.leadS, enterS - claimS + WARN_S + 2 * dtS);
    }
  }
  return passes;
}
