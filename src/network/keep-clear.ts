import { headingAtDistance, nearestOnPolyline, pointAtDistance } from '../geo/polyline';
import type { CompiledCity } from './types';
import type { CrossingSpan, CWalkLink } from './walk';

/**
 * TASK-169: a stretch of a lane that queued traffic keeps clear (architecture section 8, keep
 * clear): no vehicle stops with its body over it unless the space beyond takes its whole body.
 * `crosswalk`: a pedestrian crossing. `mouth`: where cars leaving a lot or garage join
 * the lane or cross it, drawn as a keep-clear marking.
 */
export interface KeepClearZone {
  lane: number;
  fromM: number;
  toM: number;
  kind: 'crosswalk' | 'mouth';
  /** A mouth's facility (`CParking.idx`); of merged mouths, the first. */
  facility?: number;
}

/** A mouth zone on the exit lane reaches this far back from the connector: a van's length
 * (5.5 m) and the 2 m gap behind the body of a car joining at its connector, plus 0.5 m. */
export const MOUTH_BEFORE_M = 8;
/** ...and this far past it: a lot exit's merge joins up to 4.4 m past its connector (Munich
 * pk:2047's far-lane exit), and the car ahead keeps a 2 m gap to it. */
export const MOUTH_AFTER_M = 6.5;
/** A lane the merge crosses to reach the exit lane is kept clear this far either side of the
 * station nearest the connector (TASK-157's crossing spans are about 6.5 m long). */
export const MOUTH_CROSSED_M = 7;

const cache = new WeakMap<CompiledCity, KeepClearZone[][]>();
const queueCache = new WeakMap<CompiledCity, KeepClearZone[][]>();

/** TASK-381: keep junction approaches open to walkers. On exits, don't reserve the far side
 * of an unmarked span when a design car (4.5 m) can stand clear of the junction and 0.5 m
 * short of the span. StVO §11(1) and the UK Highway Code rules 151 and 192 motivate keeping
 * junctions and crossings clear, not the 5 m model distance. Walker priority (including
 * Uniform Vehicle Code §§11-502–503 in TASK-373) and active holds are separate. */
export function reservesCrossingSpace(
  city: CompiledCity,
  crossing: NonNullable<CWalkLink['crossing']>,
  span: CrossingSpan,
): boolean {
  if (crossing.control !== 'unmarked') return true;
  const lane = city.lanes[span.lane]!;
  const road = city.roads[lane.road]!;
  const conflicts = (idx: number) => city.movements[idx]!.conflicts.length > 0;
  return (
    road.group !== undefined ||
    (span.atM - span.halfM < 5 && lane.in.some(conflicts)) ||
    (road.to === crossing.node && lane.out.some(conflicts))
  );
}

/**
 * The keep-clear zones of each lane, sorted by `fromM`, overlapping zones of a kind merged.
 * Mouths are the exits of lots and garages that have spaces, on public lanes (not lot aisles or
 * a junction group's inner roads): on the exit lane around the connector, and on every lane of
 * the exit's street that lies between the facility and the exit lane, which its cars cross.
 * `queueOnly` excludes crossings without a static reserve, not from other uses such as a
 * parking lot's manoeuvre interlock.
 */
export function keepClearZones(city: CompiledCity, queueOnly = false): KeepClearZone[][] {
  const selected = queueOnly ? queueCache : cache;
  let zones = selected.get(city);
  if (zones) return zones;
  const byLane = queueOnly
    ? keepClearZones(city).map((lane) => lane.filter((zone) => zone.kind === 'mouth'))
    : city.lanes.map((): KeepClearZone[] => []);
  for (const { crossing } of city.walk.links) {
    if (!crossing) continue;
    for (const span of crossing.spans) {
      if (queueOnly && !reservesCrossingSpace(city, crossing, span)) continue;
      const lane = city.lanes[span.lane]!;
      byLane[lane.idx]!.push({
        lane: lane.idx,
        fromM: Math.max(0, span.atM - span.halfM),
        toM: Math.min(lane.lengthM, span.atM + span.halfM),
        kind: 'crosswalk',
      });
    }
  }
  if (!queueOnly) addMouthZones(city, byLane);
  zones = byLane.map((list) => {
    list.sort((a, b) => a.fromM - b.fromM || a.kind.localeCompare(b.kind));
    const merged: KeepClearZone[] = [];
    for (const zone of list) {
      const last = merged.findLast((z) => z.kind === zone.kind);
      if (last && zone.fromM <= last.toM) last.toM = Math.max(last.toM, zone.toM);
      else merged.push({ ...zone });
    }
    return merged.sort((a, b) => a.fromM - b.fromM);
  });
  selected.set(city, zones);
  return zones;
}

function addMouthZones(city: CompiledCity, byLane: KeepClearZone[][]) {
  const aisles = new Set(city.lots?.flatMap((lot) => lot.aisles) ?? []);
  const departures = new Set(
    city.parkingSpaces?.flatMap((s) => (s.departure === undefined ? [] : [s.departure])) ?? [],
  );
  // TASK-523: each street's roads, found once (the Lübeck region scanned its roads for each exit).
  let byStreet: Map<string, CompiledCity['roads']> | undefined;
  const streets = () => {
    if (!byStreet) {
      byStreet = new Map();
      for (const road of city.roads) {
        if (road.streetGroupId === null) continue;
        const list = byStreet.get(road.streetGroupId);
        if (list) list.push(road);
        else byStreet.set(road.streetGroupId, [road]);
      }
    }
    return byStreet;
  };
  let current = -1;
  const mouth = (lane: number, fromM: number, toM: number) => {
    const length = city.lanes[lane]!.lengthM;
    if (fromM < length && toM > 0)
      byLane[lane]!.push({
        lane,
        fromM: Math.max(0, fromM),
        toM: Math.min(length, toM),
        kind: 'mouth',
        facility: current,
      });
  };
  for (const facility of city.parking) {
    if ((facility.kind !== 'lot' && facility.kind !== 'garage') || !facility.capacity) continue;
    current = facility.idx;
    for (const index of facility.connectorsOut) {
      const connector = city.connectors[index]!;
      const lane = city.lanes[connector.lane]!;
      const road = city.roads[lane.road]!;
      if (departures.has(index) || aisles.has(road.id) || road.group !== undefined) continue;
      mouth(lane.idx, connector.positionM - MOUTH_BEFORE_M, connector.positionM + MOUTH_AFTER_M);
      const at = pointAtDistance(lane.polyline, lane.cumulative, connector.positionM);
      const heading = headingAtDistance(lane.polyline, lane.cumulative, connector.positionM);
      const side = (p: { x: number; y: number }) =>
        Math.sign(Math.cos(heading) * (p.y - at.y) - Math.sin(heading) * (p.x - at.x));
      const facilitySide = side(facility.centroid);
      // The exit's road, or every road of its street, in their order.
      const street = road.streetGroupId === null ? [road] : streets().get(road.streetGroupId)!;
      for (const other of street) {
        for (const i of other.lanes) {
          if (i === lane.idx) continue;
          const crossed = city.lanes[i]!;
          const near = nearestOnPolyline(crossed.polyline, at);
          if (near.along <= 0 || near.along >= crossed.lengthM) continue;
          if (side(near.point) !== facilitySide || near.away > 2 * lane.widthM * road.lanes.length)
            continue;
          mouth(i, near.along - MOUTH_CROSSED_M, near.along + MOUTH_CROSSED_M);
        }
      }
    }
  }
}
