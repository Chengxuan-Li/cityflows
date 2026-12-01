import type { CompiledCity } from '../../network';
import type { RailGraph } from '../../network/rail';
import { trainDefaults, type TrainRoute } from '../../network/trains';
import type { createVehicleProfiles } from '../vehicle';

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
