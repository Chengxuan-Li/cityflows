import { pointAtDistance, segmentDistance, segmentsIntersect } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { City } from '../schema';
import { crossingSpan, servedSignal, STOP_CLEAR_M, type CrossingSource } from './crossings';
import { STOP_POSITION, STOP_POSITION_CROSSING } from './junctions';
import { trackGrade } from './rail';
import type { CLane, CompiledCity } from './types';

/** Where an ungranted vehicle stops on each lane (architecture, TASK-072 stop positions). At a
 * served signal (TASK-094, B53) the stop line lies 0.5 m short of the far edge of the crossing,
 * which `crossingPlacement` keeps out of the lane's first half; without a crossing (turned off,
 * or none fits) TASK-072's 3 m before the lane end on lanes of 10 m or more. Elsewhere the lane
 * end, moved back where a car waiting there would stand in another road's lane or movement
 * (`clearStop`, TASK-471): other crossings are decorative. TASK-255: at a signal's stop position
 * (`STOP_POSITION`) whatever the lane's length, at the node where the signal is mapped at its
 * stop line, and 3 m before it where it is mapped on its crossing (`STOP_POSITION_CROSSING`:
 * Freiburg's r:1078, 5 m, stopped on the cycle crossing, 4.3 m past the painted line; r:838's
 * lanes of 9.7 to 11.2 m stopped at the node or 3 m before it). */
export function populateStops(
  city: CompiledCity,
  source?: CrossingSource & { nodes?: City['nodes']; rail?: City['rail'] },
): void {
  const tracks = Object.values(source?.rail?.tracks ?? {})
    .filter((t) => trackGrade(t) === 'ground' || trackGrade(t) === 'covered')
    .map((t) => t.line);
  for (const lane of city.lanes) {
    const road = city.roads[lane.road]!;
    // TASK-131: an inner road of a junction group carries no control and no stop line.
    if (road.group !== undefined) {
      lane.stopM = lane.lengthM;
      continue;
    }
    if (!servedSignal(city, road)) {
      lane.stopM = lane.lengthM;
      if (lane.out.length) clearStop(city, lane, tracks, source);
      continue;
    }
    const span = crossingSpan(city, lane, true, source);
    const inferred = source?.nodes?.[city.nodes[road.to]!.id]?.provenance.inferred;
    lane.stopM = span
      ? span.farM - STOP_CLEAR_M
      : inferred?.includes(STOP_POSITION)
        ? Math.max(0, lane.lengthM - (inferred.includes(STOP_POSITION_CROSSING) ? 3 : 0))
        : lane.lengthM - (lane.lengthM >= 10 ? 3 : 0);
  }
}

/** TASK-471's design car: 4.5 by 1.8 m, waiting the simulation's standstill gap (`idm.minGapM`,
 * 2 m) short of its line. Other lanes and movements count as bands as wide as the car. */
export const DESIGN_CAR = { lengthM: 4.5, widthM: 1.8, gapM: 2 };
/** TASK-471: how far a line moves back at most. */
export const STOP_BACK_M = 14;
const STEP_M = 0.1;

/** The design car waiting at `stopM`: a box from its front, `gapM` short of the line, straight
 * to its rear one car length back along the lane (straight on before the lane's start). */
export function waitingBody(lane: CLane, stopM: number): Vec2[] {
  const frontM = stopM - DESIGN_CAR.gapM;
  const front = pointAtDistance(lane.polyline, lane.cumulative, Math.max(0, frontM));
  const backM = frontM - DESIGN_CAR.lengthM;
  let rear = pointAtDistance(lane.polyline, lane.cumulative, Math.max(0, backM));
  if (backM < 0) {
    const p = lane.polyline[0]!,
      q = lane.polyline[1]!;
    const l = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    rear = { x: p.x + ((q.x - p.x) / l) * backM, y: p.y + ((q.y - p.y) / l) * backM };
  }
  const length = Math.hypot(front.x - rear.x, front.y - rear.y) || 1;
  const nx = (-(front.y - rear.y) / length) * (DESIGN_CAR.widthM / 2),
    ny = ((front.x - rear.x) / length) * (DESIGN_CAR.widthM / 2);
  return [
    { x: front.x + nx, y: front.y + ny },
    { x: front.x - nx, y: front.y - ny },
    { x: rear.x - nx, y: rear.y - ny },
    { x: rear.x + nx, y: rear.y + ny },
  ];
}

function inside(p: Vec2, box: readonly Vec2[]) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = box[i]!,
      b = box[(i + 1) % 4]!;
    const s = Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
    if (s && sign && s !== sign) return false;
    if (s) sign = s;
  }
  return true;
}

/** Whether a line's band, as wide as the design car, reaches into `box`. */
export function bandTouches(line: readonly Vec2[], box: readonly Vec2[]): boolean {
  const within = DESIGN_CAR.widthM / 2;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!,
      b = line[i]!;
    if (inside(a, box) || inside(b, box)) return true;
    for (let k = 0; k < 4; k++) {
      const c = box[k]!,
        d = box[(k + 1) % 4]!;
      if (
        segmentsIntersect(a, b, c, d) ||
        segmentDistance(c, a, b) < within ||
        segmentDistance(a, c, d) < within ||
        segmentDistance(b, c, d) < within
      )
        return true;
    }
  }
  return false;
}

/** TASK-471: the lanes and movements of other roads at a lane's end node and its junction group
 * that pass within 25 m of the lane's end (the reach of a body moved back `STOP_BACK_M`). */
export function otherFields(city: CompiledCity, lane: CLane): (readonly Vec2[])[] {
  const road = city.roads[lane.road]!;
  const node = city.nodes[road.to]!;
  const members = node.group === undefined ? [node.idx] : city.groups![node.group]!.nodes;
  const fields: (readonly Vec2[])[] = [];
  for (const r of city.roads)
    if (r.idx !== road.idx && (members.includes(r.from) || members.includes(r.to)))
      for (const l of r.lanes) fields.push(city.lanes[l]!.polyline);
  for (const n of members)
    for (const m of city.nodes[n]!.movements) {
      const movement = city.movements[m]!;
      if (city.lanes[movement.fromLane]!.road !== road.idx) fields.push(movement.polyline);
    }
  const end = lane.polyline.at(-1)!;
  return fields.filter((line) =>
    line.some((p, i) => i > 0 && segmentDistance(end, line[i - 1]!, p) < 25),
  );
}

/** TASK-471: whether the design car waiting at a lane's line is clear of the lanes and movements
 * of other roads there; a lane with movements, not moved and not clear, is one the rule left. */
export function waitsClear(city: CompiledCity, lane: CLane): boolean {
  const body = waitingBody(lane, lane.stopM);
  return !otherFields(city, lane).some((line) => bandTouches(line, body));
}

/**
 * TASK-471: a car waiting at a junction stands outside every other road's lane and movement there.
 * Where the design car at the lane's end reaches into a lane or movement of another road at the
 * end node or its junction group (`otherFields`), the line moves back in 0.1 m steps to the first
 * place where it reaches into none, nor into a crossing its own road draws or an at-grade track
 * that it was clear of at the end; at most `STOP_BACK_M`, with a car and its gap left on the lane.
 * A lane without such a place keeps the end (`waitsClear` lists it).
 */
function clearStop(
  city: CompiledCity,
  lane: CLane,
  tracks: readonly (readonly Vec2[])[],
  source?: CrossingSource,
) {
  const fields = otherFields(city, lane);
  const today = waitingBody(lane, lane.stopM);
  if (!fields.some((line) => bandTouches(line, today))) return;
  const end = lane.polyline.at(-1)!;
  const clearTracks = tracks.filter(
    (line) =>
      line.some((p, i) => i > 0 && segmentDistance(end, line[i - 1]!, p) < 25) &&
      !bandTouches(line, today),
  );
  // The crossings of its own road along the lane, in lane metres.
  const spans = [true, false].flatMap((atEnd) => {
    const span = crossingSpan(city, lane, atEnd, source);
    return span
      ? [[Math.min(span.nearM, span.farM), Math.max(span.nearM, span.farM)] as const]
      : [];
  });
  const onSpan = (stopM: number) => {
    const front = stopM - DESIGN_CAR.gapM;
    return spans.filter(([a, b]) => a < front && b > front - DESIGN_CAR.lengthM);
  };
  const clearSpans = spans.filter((s) => !onSpan(lane.stopM).includes(s));
  for (let k = 1; k * STEP_M <= STOP_BACK_M + 1e-9; k++) {
    const stopM = lane.lengthM - k * STEP_M;
    if (stopM < DESIGN_CAR.lengthM + DESIGN_CAR.gapM) break;
    if (onSpan(stopM).some((s) => clearSpans.includes(s))) continue;
    const body = waitingBody(lane, stopM);
    if (fields.some((line) => bandTouches(line, body))) continue;
    if (clearTracks.some((line) => bandTouches(line, body))) continue;
    lane.stopM = stopM;
    lane.stopMoved = true;
    return;
  }
}
