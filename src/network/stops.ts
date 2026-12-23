import Flatbush from 'flatbush';
import {
  pointAtDistance,
  polylineCrossings,
  segmentDistance,
  segmentsIntersect,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { City, WalkLink } from '../schema';
import {
  crossingEnabled,
  crossingPlacement,
  crossingSpan,
  nodeRoads,
  servedSignal,
  STOP_CLEAR_M,
  type CrossingSource,
} from './crossings';
import { STOP_POSITION, STOP_POSITION_CROSSING } from './junctions';
import { trackGrade } from './rail';
import type { CLane, CompiledCity } from './types';

/** Where an ungranted vehicle stops on each lane (architecture, TASK-072 stop positions). At a
 * served signal (TASK-094, B53) the stop line lies 0.5 m short of the far edge of the crossing,
 * which `crossingPlacement` keeps out of the lane's first half; without a crossing (turned off,
 * or none fits) TASK-072's 3 m before the lane end on lanes of 10 m or more. Elsewhere the lane
 * end. Either moves back where a car waiting there would stand in another road's lane or movement
 * (`clearStop`, TASK-471; at signals TASK-447 A), at one line across the approach (`oneLine`). TASK-255: at a signal's stop position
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
    // A second pass (a recompile of the same graph) starts from the unmoved lines.
    delete lane.stopMoved;
    // TASK-131: an inner road of a junction group carries no control and no stop line.
    if (road.group !== undefined || !servedSignal(city, road)) {
      lane.stopM = lane.lengthM;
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
  // TASK-447 A: a signal's lanes too; a car waiting at a red stands clear of the movements that
  // have the green (RiLSA and RASt 06 place the stop line so; MUTCD 3B.16 behind the crossing
  // path, TSRGD 1001 where a waiting vehicle leaves the junction clear).
  for (const road of city.roads) {
    if (road.group !== undefined) continue;
    const lanes = road.lanes.map((i) => city.lanes[i]!);
    const checks = new Map(
      lanes
        .filter((lane) => lane.out.length)
        .map((lane) => [lane, placeCheck(city, lane, tracks, source)] as const),
    );
    const before = new Map(lanes.map((lane) => [lane, lane.stopM]));
    for (const [lane, check] of checks) clearStop(lane, check);
    oneLine(lanes, checks, before, servedSignal(city, road));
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
  // A segment farther than `within` from the box's bounds (a micrometre over) touches it nowhere:
  // its ends lie outside a convex box of some area (`inside` is exact there), its edges' bounds miss
  // the box's, and each distance below exceeds `within`. Skipped, as the stops' search of every
  // lane's fields spent most of its time on such segments; a box of no area is tested in full.
  const o = box[0]!;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    area = 0;
  for (let k = 0; k < 4; k++) {
    const c = box[k]!,
      d = box[(k + 1) % 4]!;
    minX = Math.min(minX, c.x);
    minY = Math.min(minY, c.y);
    maxX = Math.max(maxX, c.x);
    maxY = Math.max(maxY, c.y);
    area += (c.x - o.x) * (d.y - o.y) - (d.x - o.x) * (c.y - o.y);
  }
  const margin = Math.abs(area) > 1e-6 ? within + 1e-6 : Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!,
      b = line[i]!;
    if (
      Math.max(a.x, b.x) < minX - margin ||
      Math.min(a.x, b.x) > maxX + margin ||
      Math.max(a.y, b.y) < minY - margin ||
      Math.min(a.y, b.y) > maxY + margin
    )
      continue;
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

/** TASK-523: the roads at any of `nodes`, in road order (each once). */
function roadsAt(city: CompiledCity, nodes: readonly number[]): CompiledCity['roads'] {
  const found = new Set<number>();
  for (const n of nodes) for (const r of nodeRoads(city, city.nodes[n]!)) found.add(r.idx);
  return [...found].sort((a, b) => a - b).map((i) => city.roads[i]!);
}

/** The member nodes of a node's junction group, or the node alone. */
function members(city: CompiledCity, node: number): number[] {
  const group = city.nodes[node]!.group;
  return group === undefined ? [node] : city.groups![group]!.nodes;
}

const within = (end: Vec2, reach: number) => (line: readonly Vec2[]) =>
  line.some((p, i) => i > 0 && segmentDistance(end, line[i - 1]!, p) < reach);

/** TASK-471: the lanes and movements of other roads at a lane's end node and its junction group
 * that pass within 25 m of the lane's end (the reach of a body moved back `STOP_BACK_M`). */
export function otherFields(city: CompiledCity, lane: CLane): (readonly Vec2[])[] {
  const road = city.roads[lane.road]!;
  const at = members(city, road.to);
  const fields: (readonly Vec2[])[] = [];
  for (const r of roadsAt(city, at))
    if (r.idx !== road.idx) for (const l of r.lanes) fields.push(city.lanes[l]!.polyline);
  for (const n of at)
    for (const m of city.nodes[n]!.movements) {
      const movement = city.movements[m]!;
      if (city.lanes[movement.fromLane]!.road !== road.idx) fields.push(movement.polyline);
    }
  return fields.filter(within(lane.polyline.at(-1)!, 25));
}

/** TASK-471 leftover (Sindelfingen r:1578#0 at n:1566): the lanes and movements of other roads at
 * a lane's start node and its group, which a line moved back must keep clear of too; not those
 * that lead onto the lane's road (the way its cars came) nor the lanes they leave from. */
export function startFields(city: CompiledCity, lane: CLane): (readonly Vec2[])[] {
  const road = city.roads[lane.road]!;
  const at = members(city, road.from);
  const into = new Set<number>();
  const feeders = new Set<number>();
  for (const n of at)
    for (const m of city.nodes[n]!.movements) {
      const movement = city.movements[m]!;
      if (city.lanes[movement.toLane]!.road !== road.idx) continue;
      into.add(m);
      feeders.add(city.lanes[movement.fromLane]!.road);
    }
  const fields: (readonly Vec2[])[] = [];
  for (const r of roadsAt(city, at))
    if (r.idx !== road.idx && !feeders.has(r.idx))
      for (const l of r.lanes) fields.push(city.lanes[l]!.polyline);
  for (const n of at)
    for (const m of city.nodes[n]!.movements) {
      const movement = city.movements[m]!;
      if (!into.has(m) && city.lanes[movement.fromLane]!.road !== road.idx)
        fields.push(movement.polyline);
    }
  return fields.filter(within(lane.polyline.at(-1)!, 25));
}

/** TASK-471: whether the design car waiting at a lane's line is clear of the lanes and movements
 * of other roads there; a lane with movements, not moved and not clear, is one the rule left. */
export function waitsClear(city: CompiledCity, lane: CLane): boolean {
  const body = waitingBody(lane, lane.stopM);
  return !otherFields(city, lane).some((line) => bandTouches(line, body));
}

/** Two convex quadrilaterals overlap. */
function quadsMeet(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  if (a.some((p) => inside(p, b)) || b.some((p) => inside(p, a))) return true;
  for (let i = 0; i < 4; i++)
    for (let k = 0; k < 4; k++)
      if (segmentsIntersect(a[i]!, a[(i + 1) % 4]!, b[k]!, b[(k + 1) % 4]!)) return true;
  return false;
}

/** A stretch of a lane, in lane metres. */
type Span = readonly [number, number];

/** TASK-523: the painted crossing ways of a walk network, in its order, under an index of their
 * boxes: once per compiled city and network, not a scan of every walk link per lane. */
const paintedCrossings = new WeakMap<
  CompiledCity,
  { source: Record<string, WalkLink>; links: WalkLink[]; index: Flatbush }
>();
function crossingLinksNear(
  city: CompiledCity,
  links: Record<string, WalkLink>,
  end: Vec2,
  reach: number,
) {
  let found = paintedCrossings.get(city);
  if (found?.source !== links) {
    const painted = Object.values(links).filter(
      (link) => link.kind === 'crossing' && link.marking !== 'none',
    );
    const index = new Flatbush(Math.max(1, painted.length));
    for (const { line } of painted) {
      let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity;
      for (const p of line) {
        x0 = Math.min(x0, p.x);
        y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x);
        y1 = Math.max(y1, p.y);
      }
      index.add(x0, y0, x1, y1);
    }
    if (!painted.length) index.add(Infinity, Infinity, Infinity, Infinity);
    index.finish();
    paintedCrossings.set(city, (found = { source: links, links: painted, index }));
  }
  // A line with a segment within `reach` of the end has its box within `reach` too.
  const margin = reach + 1e-6;
  return found.index
    .search(end.x - margin, end.y - margin, end.x + margin, end.y + margin)
    .filter((i) => i < found.links.length)
    .sort((a, b) => a - b)
    .map((i) => found.links[i]!);
}

/** Half the length along a lane of a mapped crossing's paint (`mappedStripes`' 2.5 m stripes). */
const MAPPED_HALF_M = 1.25;

/**
 * The crossings on a lane a waiting car must keep off, in lane metres: those its own road draws
 * at either end (`crossingSpan`), and (TASK-471 leftover) the mapped crossing ways painted across
 * it, 2.5 m along the lane where they cross its centreline; and the stripes of other road ends'
 * crossings at its end node, as quadrilaterals (an acute arm's zebra under its last metres).
 */
function crossingsOn(
  city: CompiledCity,
  lane: CLane,
  source?: CrossingSource & { walk?: City['walk'] },
) {
  const road = city.roads[lane.road]!;
  const spans: Span[] = [true, false].flatMap((atEnd) => {
    const span = crossingSpan(city, lane, atEnd, source);
    return span
      ? [[Math.min(span.nearM, span.farM), Math.max(span.nearM, span.farM)] as const]
      : [];
  });
  const near = within(lane.polyline.at(-1)!, 25);
  const links = source?.walk?.links;
  for (const link of links ? crossingLinksNear(city, links, lane.polyline.at(-1)!, 25) : []) {
    if (!near(link.line)) continue;
    if ((link.layer ?? source!.walk!.nodes[link.from]!.layer) !== road.grade) continue;
    for (const hit of polylineCrossings(link.line, lane.polyline))
      spans.push([hit.alongB - MAPPED_HALF_M, hit.alongB + MAPPED_HALF_M]);
  }
  const stripes: (readonly Vec2[])[] = [];
  for (const other of nodeRoads(city, city.nodes[road.to]!)) {
    if (other.idx === road.idx) continue;
    for (const atEnd of [true, false]) {
      if ((atEnd ? other.to : other.from) !== road.to) continue;
      if (!crossingEnabled(city, other, atEnd, source)) continue;
      stripes.push(...crossingPlacement(city, other, atEnd, source).stripes);
    }
  }
  return { spans, stripes };
}

/**
 * TASK-471: a car waiting at a junction stands outside every other road's lane and movement there.
 * Where the design car at the lane's end reaches into a lane or movement of another road at the
 * end node or its junction group (`otherFields`), the line may move back (`clearStop`) to a place
 * where it reaches into none, nor into the lanes and movements of other roads at its start node
 * (`startFields`), nor into an at-grade track that it was clear of at the end, with a car and its
 * gap left on the lane. It keeps off every crossing on the lane (`crossingsOn`; StVO section 12,
 * Highway Code rule 191, MUTCD 3B.16: no waiting on a crosswalk), or where `strict` is false off
 * those it was not on at the end (the first version's rule).
 */
function placeCheck(
  city: CompiledCity,
  lane: CLane,
  tracks: readonly (readonly Vec2[])[],
  source?: CrossingSource,
) {
  const fields = otherFields(city, lane);
  const today = waitingBody(lane, lane.stopM);
  const onSpan = (spans: Span[], stopM: number) => {
    const front = stopM - DESIGN_CAR.gapM;
    return spans.filter(([a, b]) => a < front && b > front - DESIGN_CAR.lengthM);
  };
  // What a moved line keeps clear of, found once a place is sought.
  let found: ReturnType<typeof keep> | undefined;
  const keep = () => {
    const end = lane.polyline.at(-1)!;
    const { spans, stripes } = crossingsOn(city, lane, source);
    return {
      behind: startFields(city, lane),
      tracks: tracks.filter((line) => within(end, 25)(line) && !bandTouches(line, today)),
      spans,
      stripes,
      was: onSpan(spans, lane.stopM),
      wasStriped: stripes.filter((q) => quadsMeet(q, today)),
    };
  };
  return {
    blocked: fields.some((line) => bandTouches(line, today)),
    fits(stopM: number, strict: boolean) {
      if (stopM < DESIGN_CAR.lengthM + DESIGN_CAR.gapM - 1e-9) return false;
      const { behind, tracks: clearTracks, spans, stripes, was, wasStriped } = (found ??= keep());
      if (onSpan(spans, stopM).some((s) => strict || !was.includes(s))) return false;
      const body = waitingBody(lane, stopM);
      return !(
        stripes.some((q) => (strict || !wasStriped.includes(q)) && quadsMeet(q, body)) ||
        fields.some((line) => bandTouches(line, body)) ||
        behind.some((line) => bandTouches(line, body)) ||
        clearTracks.some((line) => bandTouches(line, body))
      );
    },
  };
}

/** TASK-471: the line of a blocked lane (`placeCheck`) moves back in 0.1 m steps from where it
 * stands (the end, or TASK-447 A a signal's line) to the first place that fits, at most
 * `STOP_BACK_M`; clear of every crossing first, else of those it was not on. A lane without such a
 * place keeps its line (`waitsClear` lists it). */
function clearStop(lane: CLane, check: ReturnType<typeof placeCheck>) {
  if (!check.blocked) return;
  const from = lane.stopM;
  for (const strict of [true, false])
    for (let k = 1; k * STEP_M <= STOP_BACK_M + 1e-9; k++) {
      const stopM = from - k * STEP_M;
      if (stopM < DESIGN_CAR.lengthM + DESIGN_CAR.gapM) break;
      if (!check.fits(stopM, strict)) continue;
      lane.stopM = stopM;
      lane.stopMoved = true;
      return;
    }
}

/**
 * TASK-471 leftover (London City n:507, the give-way line of r:509 in two offset pieces): an
 * approach's lanes stop at one line. Where the rule moved a lane's line, every lane of the road
 * stops as far back from its own line (the end, or a signal's) as the farthest (a line parallel
 * to the cut), if each lane with movements has a place there (`placeCheck`, as its own move
 * allows); else each keeps its own, and at a signal every lane its signal's line.
 * A stop or give-way line runs across the whole approach (TSRGD diagrams 1002.1 and 1003, StVO
 * sign 294), and a car past its neighbour's line could not change into that lane.
 */
function oneLine(
  lanes: CLane[],
  checks: Map<CLane, ReturnType<typeof placeCheck>>,
  before: Map<CLane, number>,
  signal: boolean,
) {
  if (!lanes.some((lane) => lane.stopMoved)) return;
  const back = Math.max(...lanes.map((lane) => before.get(lane)! - lane.stopM));
  const fits = lanes.every((lane) => {
    const check = checks.get(lane);
    const stopM = before.get(lane)! - back;
    return check ? check.fits(stopM, false) : stopM >= 0;
  });
  if (!fits) {
    // TASK-447 A: a signal's line is drawn as one line through its lanes' stops (Philadelphia
    // r:1226 at n:642, one lane of five 1.9 m back, drew a dog-leg): it moves for all or none.
    if (signal)
      for (const lane of lanes) {
        lane.stopM = before.get(lane)!;
        delete lane.stopMoved;
      }
    return;
  }
  for (const lane of lanes) {
    const stopM = before.get(lane)! - back;
    if (Math.abs(lane.stopM - stopM) < 1e-9) continue;
    lane.stopM = stopM;
    lane.stopMoved = true;
  }
}
