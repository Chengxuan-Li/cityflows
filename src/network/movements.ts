import {
  cumulativeLengths,
  distance,
  headingAtDistance,
  pointInPolygon,
  sampleArc,
  sampleBezier,
  segmentDistance,
  vertexNormals,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import { movementId, type DrivingSide, type Node, type TurnRule } from '../schema';
import { BODY_M, PART_M, PART_TOLERANCE_M, pathsIntersect, pathsNear } from './conflicts';
import { defaultSlice, orderBranches, roadPair, type ContinuationPairs } from './continuity';
import { lotTurnaroundPath } from './lot-turnaround';
import type { CLane, CMovement, CNode, CRoad, Turn } from './types';

function signedAngle(from: number, to: number): number {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

function classify(angle: number, merge: boolean, diverge: boolean, sameStreet: boolean): Turn {
  if (sameStreet || Math.abs(angle) > (5 * Math.PI) / 6) return 'uturn';
  if (Math.abs(angle) < Math.PI / 6) return merge ? 'merge' : diverge ? 'diverge' : 'through';
  return angle > 0 ? 'right' : 'left';
}

// Architecture 5.2 step 3. Lane 0 is the leftmost lane under both driving sides; the side only
// decides which end of the lane block is the curb and which the median.
function defaultPair(
  turn: Turn,
  from: number,
  to: number,
  fromCount: number,
  toCount: number,
  side: DrivingSide,
): boolean {
  if (fromCount === 1 && turn !== 'uturn') return true;
  const fromCurb = side === 'right' ? fromCount - 1 - from : from;
  const toCurb = side === 'right' ? toCount - 1 - to : to;
  switch (turn) {
    case 'left':
      return from === 0 && to === 0;
    case 'right':
      return from === fromCount - 1 && to === toCount - 1;
    case 'uturn':
      return side === 'right'
        ? from === 0 && to === 0
        : from === fromCount - 1 && to === toCount - 1;
    case 'merge':
    case 'diverge':
      return fromCurb === toCurb;
    case 'through': {
      const fromMedian = fromCount - 1 - fromCurb;
      const toMedian = toCount - 1 - toCurb;
      return (
        toMedian === Math.min(fromMedian, toCount - 1) || (fromCurb === 0 && toMedian >= fromCount)
      );
    }
  }
}

function bestRule(rules: TurnRule[], from: number, to: number): TurnRule | undefined {
  let best: TurnRule | undefined;
  let specificity = -1;
  for (const rule of rules) {
    if (
      (rule.fromLane !== undefined && rule.fromLane !== from) ||
      (rule.toLane !== undefined && rule.toLane !== to)
    )
      continue;
    const score = Number(rule.fromLane !== undefined) + Number(rule.toLane !== undefined);
    if (score >= specificity) {
      best = rule;
      specificity = score;
    }
  }
  return best;
}

const continuing = (turn: Turn) => turn === 'through' || turn === 'merge' || turn === 'diverge';

// TASK-282: the turn across the oncoming flow (left under right-hand traffic, right under
// left-hand) ranks with merges and diverges below through traffic; the near-side turn ranks with it.
const turnRank = (turn: Turn, side: DrivingSide) =>
  turn === 'uturn'
    ? 0
    : turn === 'through' || turn === (side === 'left' ? 'left' : 'right')
      ? 2
      : 1;

export function generateMovements(
  node: CNode,
  source: Node,
  incoming: CRoad[],
  outgoing: CRoad[],
  headings: { start: number; end: number }[],
  lanes: CLane[],
  side: DrivingSide,
  movements: CMovement[],
  continuation?: ContinuationPairs,
  preservedHeadings?: { start: number; end: number }[],
  /** TASK-083: the path of a through movement on a through road, along its reference lines. */
  throughPath?: (a: CLane, b: CLane) => Vec2[] | undefined,
): void {
  const highestRank = Math.max(0, ...incoming.map((road) => road.classRank));
  const isMinor = (road: CRoad) =>
    (node.control === 'yield' || node.control === 'stop') &&
    (source.minorRoads.length ? source.minorRoads.includes(road.id) : road.classRank < highestRank);
  const approachAngle = (from: CRoad, to: CRoad) =>
    signedAngle(headings[from.idx]!.end, headings[to.idx]!.start);
  const smallAngle = (from: CRoad, to: CRoad) => Math.abs(approachAngle(from, to)) < Math.PI / 6;
  const isUturn = (from: CRoad, to: CRoad) =>
    (from.streetGroupId !== null && from.streetGroupId === to.streetGroupId) ||
    Math.abs(approachAngle(from, to)) > (5 * Math.PI) / 6;
  const merge = (from: CRoad, to: CRoad) =>
    outgoing.filter((road) => !isUturn(from, road)).length === 1 &&
    incoming.filter((road) => smallAngle(road, to)).length >= 2;
  const diverge = (from: CRoad, to: CRoad) =>
    incoming.filter((road) => !isUturn(road, to)).length === 1 &&
    outgoing.filter((road) => smallAngle(from, road)).length >= 2;
  const shareClass = (a: CLane, b: CLane) =>
    a.allowed.some((vehicle) => b.allowed.includes(vehicle));

  const add = (a: CLane, b: CLane, turn: Turn, priority: number, turnaround?: Vec2[]) => {
    const start = a.polyline.at(-1)!;
    const end = b.polyline[0]!;
    const startHeading =
      preservedHeadings?.[a.idx]?.end ?? headingAtDistance(a.polyline, a.cumulative, a.lengthM);
    const endHeading =
      preservedHeadings?.[b.idx]?.start ?? headingAtDistance(b.polyline, b.cumulative, 0);
    const straight =
      distance(start, end) < 0.01 ||
      (turn === 'through' &&
        Math.abs(
          (end.x - start.x) * Math.sin(startHeading) - (end.y - start.y) * Math.cos(startHeading),
        ) <= 0.5 &&
        Math.abs(signedAngle(startHeading, endHeading)) < Math.PI / 36);
    const control = distance(start, end) * 0.4;
    const along = continuing(turn) ? throughPath?.(a, b) : undefined;
    const path = turnaround ?? along;
    const polyline = path
      ? path
      : straight
        ? [start, end]
        : sampleBezier(
            start,
            {
              x: start.x + control * Math.cos(startHeading),
              y: start.y + control * Math.sin(startHeading),
            },
            {
              x: end.x - control * Math.cos(endHeading),
              y: end.y - control * Math.sin(endHeading),
            },
            end,
          );
    const cumulative = cumulativeLengths(polyline);
    const idx = movements.length;
    movements.push({
      idx,
      id: movementId(a.id, b.id),
      fromLane: a.idx,
      toLane: b.idx,
      node: node.idx,
      turn,
      polyline,
      cumulative,
      lengthM: cumulative.at(-1)!,
      conflicts: [],
      conflictZones: [],
      // TASK-269 (D4): no road ranks above another on a mini-roundabout, and no turn above another.
      priority: node.miniRoundabout ? 0 : priority,
      neverGreen: false,
    });
    node.movements.push(idx);
    a.out.push(idx);
    b.in.push(idx);
  };

  for (const from of incoming) {
    const majorRank = isMinor(from) ? 0 : from.classRank;
    const targets = outgoing.map((to) => ({
      to,
      turn: classify(
        approachAngle(from, to),
        merge(from, to),
        diverge(from, to),
        to.streetGroupId !== null && to.streetGroupId === from.streetGroupId,
      ),
      rules: source.turnRules.filter((rule) => rule.from === from.id && rule.to === to.id),
    }));
    // TASK-131: a trunk splitting into two branches that would share more than one of its lanes
    // takes TASK-071's slices instead of the curb-side pairs, which cross (Munich r:846 at n:478).
    const diverging = targets.filter(({ turn }) => turn === 'diverge').map(({ to }) => to);
    const sliced =
      !continuation &&
      diverging.length === 2 &&
      diverging.reduce((sum, r) => sum + Math.min(r.lanes.length, from.lanes.length), 0) >
        from.lanes.length + 1
        ? orderBranches(diverging, headings, headings[from.idx]!.end, true)
        : undefined;
    const slice = (to: CRoad) =>
      new Set(
        defaultSlice(
          from.lanes.length,
          sliced!.map((r) => r.lanes.length),
          sliced!.indexOf(to),
          0,
          side,
        ).map(([a, b]) => `${a}:${b}`),
      );
    for (const { to, turn, rules } of targets) {
      const pairs = sliced?.includes(to) ? slice(to) : undefined;
      for (const fromIdx of from.lanes) {
        const a = lanes[fromIdx]!;
        for (const toIdx of to.lanes) {
          const b = lanes[toIdx]!;
          const rule = bestRule(rules, a.lane, b.lane);
          if (rule?.allowed === false || (turn === 'uturn' && !rule?.allowed)) continue;
          const explicitLane = rule?.fromLane !== undefined || rule?.toLane !== undefined;
          if (
            !explicitLane &&
            !(continuation?.has(roadPair(from, to))
              ? continuation.get(roadPair(from, to))!.has(`${a.lane}:${b.lane}`)
              : pairs
                ? pairs.has(`${a.lane}:${b.lane}`)
                : defaultPair(turn, a.lane, b.lane, from.lanes.length, to.lanes.length, side))
          )
            continue;
          if (!shareClass(a, b)) continue;
          const turnaround = rule?.provenance.inferred?.includes('lotTurnaround');
          const path = turnaround ? lotTurnaroundPath(a, b) : undefined;
          if (turnaround && !path) continue;
          add(a, b, turn, majorRank * 10 + turnRank(turn, side), path);
        }
      }
    }

    // Fallback (5.2 step 3): a lane left without any movement inherits its nearest served
    // lane's turns, so a two-lane road facing a single exit gets a dual turn.
    if (continuation && targets.some(({ to }) => continuation.has(roadPair(from, to)))) continue;
    const served = from.lanes.filter((idx) =>
      lanes[idx]!.out.some((idx) => movements[idx]!.turn !== 'uturn'),
    );
    if (served.length === 0) continue;
    for (const fromIdx of from.lanes) {
      const a = lanes[fromIdx]!;
      if (a.out.length > 0) continue;
      const nearest =
        lanes[
          served.reduce((best, idx) =>
            Math.abs(lanes[idx]!.lane - a.lane) < Math.abs(lanes[best]!.lane - a.lane) ? idx : best,
          )
        ]!;
      for (const template of nearest.out.map((idx) => movements[idx]!)) {
        if (template.turn === 'uturn') continue;
        const target = targets.find(({ to }) => to.idx === lanes[template.toLane]!.road)!;
        const shifted = Math.min(
          target.to.lanes.length - 1,
          Math.max(0, lanes[template.toLane]!.lane + a.lane - nearest.lane),
        );
        const b = lanes[target.to.lanes[shifted]!]!;
        if (bestRule(target.rules, a.lane, b.lane)?.allowed === false || !shareClass(a, b))
          continue;
        if (!a.out.some((idx) => movements[idx]!.toLane === b.idx))
          add(a, b, template.turn, template.priority);
      }
    }
  }

  // TASK-085 (B39): at a split, merge, narrowing or widening as TASK-071 classifies it
  // (uncontrolled, every movement through, merge or diverge, every road end within 30 degrees
  // of one axis), every trunk lane that lines up with a branch lane under TASK-071's default
  // slice gets a movement into it unless a rule bans it, so lanes continue as they physically
  // do even where lane rules or the curb-side pairing left a branch lane unfed. Nothing is
  // removed.
  if (
    node.control !== 'uncontrolled' ||
    !node.movements.length ||
    node.movements.some((idx) => !continuing(movements[idx]!.turn))
  )
    return;
  const ends = [
    ...incoming.map((road) => ({ road, entering: true, heading: headings[road.idx]!.end })),
    ...outgoing.map((road) => ({ road, entering: false, heading: headings[road.idx]!.start })),
  ];
  const groups = [true, false].map((forward) =>
    ends.filter((end) => Math.cos(end.heading - ends[0]!.heading) > 0 === forward),
  );
  let axis: number | undefined;
  const slices: { split: boolean; trunk: CRoad; branches: CRoad[]; heading: number }[] = [];
  for (const group of groups) {
    if (!group.length) continue;
    const into = group.filter((end) => end.entering).map((end) => end.road);
    const out = group.filter((end) => !end.entering).map((end) => end.road);
    if (!into.length || !out.length || (into.length > 1 && out.length > 1)) return;
    const split =
      into.length === 1 && (out.length > 1 || into[0]!.lanes.length >= out[0]!.lanes.length);
    const trunk = (split ? into : out)[0]!;
    const trunkHeading = headings[trunk.idx]![split ? 'end' : 'start'];
    axis ??= trunkHeading;
    const heading = axis + (Math.cos(trunkHeading - axis) < 0 ? Math.PI : 0);
    slices.push({ split, trunk, branches: split ? out : into, heading });
  }
  if (ends.some((end) => Math.abs(Math.cos(end.heading - axis!)) < Math.cos(Math.PI / 6) - 1e-9))
    return;
  for (const { split, trunk, branches, heading } of slices) {
    const ordered = orderBranches(branches, headings, heading, split);
    let cursor = 0;
    for (const [position, branch] of ordered.entries()) {
      const matches = defaultSlice(
        trunk.lanes.length,
        ordered.map((road) => road.lanes.length),
        position,
        cursor,
        side,
      );
      if (matches.length) cursor = matches.at(-1)![0] + 1;
      const from = split ? trunk : branch,
        to = split ? branch : trunk;
      const turn = classify(
        approachAngle(from, to),
        merge(from, to),
        diverge(from, to),
        to.streetGroupId !== null && to.streetGroupId === from.streetGroupId,
      );
      if (!continuing(turn)) continue;
      const rules = source.turnRules.filter((rule) => rule.from === from.id && rule.to === to.id);
      for (const [trunkLane, branchLane] of matches) {
        const a = lanes[from.lanes[split ? trunkLane : branchLane]!]!;
        const b = lanes[to.lanes[split ? branchLane : trunkLane]!]!;
        if (a.out.some((idx) => movements[idx]!.toLane === b.idx)) continue;
        if (bestRule(rules, a.lane, b.lane)?.allowed === false || !shareClass(a, b)) continue;
        add(a, b, turn, from.classRank * 10 + turnRank(turn, side));
      }
    }
  }
}

/** The signed angle a path sweeps round `centre` (positive: clockwise on the map, with y south). */
function sweepAround(points: Vec2[], centre: Vec2): number {
  let total = 0;
  for (let i = 1; i < points.length; i++)
    total += signedAngle(
      Math.atan2(points[i - 1]!.y - centre.y, points[i - 1]!.x - centre.x),
      Math.atan2(points[i]!.y - centre.y, points[i]!.x - centre.x),
    );
  return total;
}

/**
 * TASK-397: at a mini-roundabout every movement passes the island on the driving side's
 * circulating side (clockwise under left-hand traffic, anticlockwise under right-hand: FGSV
 * Merkblatt für die Anlage von Kreisverkehren, 2006; DMRB CD 116). A path that already keeps
 * `clearM` off the island and sweeps round it in that sense stays (a near-side turn at the
 * corner); every other path is routed round: from the lane end on its own tangent onto the
 * circle of radius `pathM` an eighth of a turn round (less on a short sweep), along the circle,
 * and off it an eighth of a turn before the exit lane, which it joins on that lane's tangent.
 * A U-turn goes all the way round. Points still nearer the island than `clearM` are pushed out to
 * it. The lane ends stay. One path for every vehicle class: a truck or bus follows it too, and
 * may overrun the traversable island with its body.
 */
export function miniRoundaboutPaths(
  node: CNode,
  movements: CMovement[],
  lanes: CLane[],
  side: DrivingSide,
  islandR: number,
  clearM: number,
  pathM: number,
): void {
  const centre = node.pos;
  const sense = side === 'left' ? 1 : -1;
  const keep = islandR + clearM;
  const at = (angle: number, r = pathM) => ({
    x: centre.x + r * Math.cos(angle),
    y: centre.y + r * Math.sin(angle),
  });
  const ahead = (p: Vec2, heading: number, d: number) => ({
    x: p.x + d * Math.cos(heading),
    y: p.y + d * Math.sin(heading),
  });
  const angleOf = (p: Vec2) => Math.atan2(p.y - centre.y, p.x - centre.x);
  for (const idx of node.movements) {
    const m = movements[idx]!;
    m.conflicts = [];
    m.conflictZones = [];
    const clear = m.polyline.every(
      (p, i) => i === 0 || segmentDistance(centre, m.polyline[i - 1]!, p) >= keep - 1e-9,
    );
    if (m.turn !== 'uturn' && clear && sweepAround(m.polyline, centre) * sense > 0) continue;
    const a = lanes[m.fromLane]!,
      b = lanes[m.toLane]!;
    const start = m.polyline[0]!,
      end = m.polyline.at(-1)!;
    const startHeading = headingAtDistance(a.polyline, a.cumulative, a.lengthM);
    const endHeading = headingAtDistance(b.polyline, b.cumulative, 0);
    const from = angleOf(start);
    let swept = (((sense * (angleOf(end) - from)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    if (m.turn === 'uturn' && swept < Math.PI) swept += 2 * Math.PI;
    const offset = Math.min(Math.PI / 4, swept / 2);
    const on = from + sense * offset,
      off = from + sense * (swept - offset);
    const tangent = (angle: number) => angle + (sense * Math.PI) / 2;
    const join = (p: Vec2, ph: number, q: Vec2, qh: number) => {
      const control = 0.4 * distance(p, q);
      return sampleBezier(p, ahead(p, ph, control), ahead(q, qh, -control), q);
    };
    const polyline = [
      ...join(start, startHeading, at(on), tangent(on)),
      ...(swept > 2 * offset + 1e-6
        ? sampleArc(centre, pathM, on, sense * (swept - 2 * offset)).slice(1)
        : []),
      ...join(at(off), tangent(off), end, endHeading).slice(1),
    ];
    for (let i = 1; i < polyline.length - 1; i++) {
      const r = distance(polyline[i]!, centre);
      if (r < keep) polyline[i] = at(angleOf(polyline[i]!), keep);
    }
    m.polyline = polyline;
    m.cumulative = cumulativeLengths(polyline);
    m.lengthM = m.cumulative.at(-1)!;
  }
}

export { PART_M };
/** TASK-502: the steepest a parted path leaves its old line, sideways per metre along it (1:4). */
const PART_SLOPE = 0.25;
/** TASK-502: the farthest a parted path leaves its old line. */
const PART_MAX_M = 1;
/** TASK-502: the spacing of a parted path's points. */
const PART_STEP_M = 0.5;
/** TASK-502: the half-width of the rounding of a parted path's shift. */
const PART_ROUND_M = 1.5;
/** TASK-502: how near the outline's edge a parted path's surface counts as on it (T38.2's 0.1 m). */
const PART_PAVED_M = 0.1;

const lineDistance = (p: Vec2, line: Vec2[]) => {
  let best = Infinity;
  for (let i = 1; i < line.length; i++)
    best = Math.min(best, segmentDistance(p, line[i - 1]!, line[i]!));
  return best;
};
const lineGap = (a: Vec2[], b: Vec2[]) =>
  Math.min(...a.map((p) => lineDistance(p, b)), ...b.map((p) => lineDistance(p, a)));

/** TASK-502: how far apart two paths from one road part: `PART_M`, or less where an end of one
 * is already nearer the other (lanes there are that close). */
function partTarget(a: CMovement, b: CMovement) {
  return Math.min(
    PART_M,
    ...[a.polyline[0]!, a.polyline.at(-1)!].map((p) => lineDistance(p, b.polyline)),
    ...[b.polyline[0]!, b.polyline.at(-1)!].map((p) => lineDistance(p, a.polyline)),
  );
}

/** `line` with points at most `step` apart, its own points kept. */
function densify(line: Vec2[], step: number): Vec2[] {
  const out = [line[0]!];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!,
      b = line[i]!;
    const n = Math.max(1, Math.ceil(distance(a, b) / step));
    for (let k = 1; k <= n; k++)
      out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

/**
 * TASK-502: the movements from neighbouring lanes of one road part. Where two such paths that
 * neither cross nor end in one lane come nearer than `PART_M`, both move apart, each by half of
 * what is missing, over the stretch where they are near, and back to their lane ends on smooth
 * ramps no steeper than `PART_SLOPE` (so the lane ends and the headings there stay). A path moves
 * at most `PART_MAX_M`, crosses no other path at the node it did not cross, comes within a body
 * of no other road's path it was clear of, and keeps its surface on the paved surface: inside the
 * node's `outline`, drawn from the unparted paths, where it was inside before. Where an end of one already lies nearer the other path
 * than `PART_M` (the lanes there are that close), they part only as far as that end. Two paths
 * that cannot part to a body (`BODY_M`) within these bounds keep their shape; two that stay nearer
 * than `PART_M` less `PART_TOLERANCE_M` fold, and `populateConflicts` makes them a pair. Reason: two paths nearer than a body width cannot both
 * be driven at once; where room allows, lanes keep a lane width apart through a junction as their
 * markings do (RASt 06 and MUTCD 3B.09: lanes keep their width through a transition).
 */
export function partPaths(
  node: CNode,
  movements: CMovement[],
  lanes: CLane[],
  outline: readonly Vec2[] = node.outline,
): void {
  if (node.miniRoundabout) return;
  const all = node.movements.map((idx) => movements[idx]!);
  const byRoad = new Map<number, CMovement[]>();
  for (const m of all) {
    if (m.turn === 'uturn' || m.lengthM < 2 * PART_STEP_M) continue;
    const road = lanes[m.fromLane]!.road;
    byRoad.set(road, [...(byRoad.get(road) ?? []), m]);
  }
  for (const group of byRoad.values()) {
    const beside: [CMovement, CMovement][] = [];
    for (const [i, a] of group.entries())
      for (const b of group.slice(i + 1))
        if (
          a.fromLane !== b.fromLane &&
          a.toLane !== b.toLane &&
          !pathsIntersect(a.polyline, b.polyline)
        )
          beside.push([a, b]);
    const close = beside.filter(
      ([a, b]) =>
        partTarget(a, b) >= BODY_M + 0.05 &&
        pathsNear(a.polyline, b.polyline, partTarget(a, b) - PART_TOLERANCE_M),
    );
    if (!close.length) continue;
    const folded = new Set<CMovement>();
    for (let round = 0; round <= group.length; round++) {
      const failed = tryParting(
        all,
        beside,
        close.filter(([a, b]) => !folded.has(a) && !folded.has(b)),
        lanes,
        outline,
      );
      if (!failed.length) break;
      for (const m of failed) folded.add(m);
    }
  }
}

/** One try at parting `close` (see `partPaths`); returns the paths that broke a bound, and
 * changes nothing then. */
function tryParting(
  all: CMovement[],
  beside: [CMovement, CMovement][],
  close: [CMovement, CMovement][],
  lanes: CLane[],
  outline: readonly Vec2[],
): CMovement[] {
  if (!close.length) return [];
  const moving = new Set(close.flat());
  const lines = new Map<CMovement, Vec2[]>();
  const normals = new Map<CMovement, Vec2[]>();
  const along = new Map<CMovement, Float64Array>();
  const shift = new Map<CMovement, Float64Array>();
  for (const m of moving) {
    const line = densify(m.polyline, PART_STEP_M);
    lines.set(m, line);
    normals.set(m, vertexNormals(line));
    along.set(m, cumulativeLengths(line));
    shift.set(m, new Float64Array(line.length));
  }
  const current = (m: CMovement) => {
    const line = lines.get(m);
    if (!line) return m.polyline;
    const n = normals.get(m)!,
      s = shift.get(m)!;
    return line.map((p, k) => ({ x: p.x + n[k]!.x * s[k]!, y: p.y + n[k]!.y * s[k]! }));
  };
  // Which side of `m`'s normal `other` lies on, at their starts.
  const sideOf = (m: CMovement, other: CMovement) => {
    const n = normals.get(m)![0]!,
      p = m.polyline[0]!,
      q = other.polyline[0]!;
    return Math.sign((q.x - p.x) * n.x + (q.y - p.y) * n.y) || 1;
  };
  const pushes = beside.filter(([a, b]) => moving.has(a) || moving.has(b));
  const targets = new Map<CMovement, Map<CMovement, number>>();
  for (const [a, b] of pushes) {
    if (!targets.has(a)) targets.set(a, new Map());
    targets.get(a)!.set(b, partTarget(a, b));
  }
  for (let iteration = 0; iteration < 40; iteration++) {
    let open = false;
    const paths = new Map([...moving].map((m) => [m, current(m)]));
    const push = new Map([...moving].map((m) => [m, new Float64Array(lines.get(m)!.length)]));
    for (const [a, b] of pushes)
      for (const [m, other] of [
        [a, b],
        [b, a],
      ] as const) {
        if (!moving.has(m)) continue;
        const line = paths.get(m)!;
        const otherLine = paths.get(other) ?? other.polyline;
        const away = -sideOf(m, other) / (moving.has(other) ? 2 : 1);
        const target = targets.get(a)!.get(b)!;
        const add = push.get(m)!;
        for (let k = 1; k < line.length - 1; k++) {
          const gap = lineDistance(line[k]!, otherLine);
          if (gap >= target - 1e-3) continue;
          // Half each when both move; all of it when the other keeps its line.
          add[k] = add[k]! + away * (target - gap);
          open = true;
        }
      }
    if (!open) break;
    for (const m of moving) {
      const s = along.get(m)!;
      const raw = shift.get(m)!.map((v, k) => v + push.get(m)![k]!);
      // The least profile above every push that leaves its line no steeper than 0.8 `PART_SLOPE`
      // (the rounding below steepens a ramp near an end a little).
      const next = new Float64Array(raw.length);
      for (let k = 1; k < raw.length - 1; k++) {
        let up = 0,
          down = 0;
        for (let j = 1; j < raw.length - 1; j++) {
          const fall = 0.8 * PART_SLOPE * Math.abs(s[k]! - s[j]!);
          up = Math.max(up, raw[j]! - fall);
          down = Math.min(down, raw[j]! + fall);
        }
        next[k] = up + down;
      }
      // Rounded off over `PART_ROUND_M` either side, so the path bends without corners; mirrored
      // with the sign turned at both ends, so the ends stay where they are.
      const total = s.at(-1)!;
      const round = new Float64Array(raw.length);
      for (let k = 1; k < raw.length - 1; k++) {
        let sum = 0,
          weight = 0;
        for (let j = 0; j < raw.length; j++)
          for (const [at, sign] of [
            [s[j]!, 1],
            [-s[j]!, -1],
            [2 * total - s[j]!, -1],
          ] as const) {
            const w = PART_ROUND_M - Math.abs(s[k]! - at);
            if (w <= 0) continue;
            sum += w * sign * next[j]!;
            weight += w;
          }
        round[k] = sum / weight;
      }
      shift.set(m, round);
    }
  }
  const failed = new Set<CMovement>();
  const result = new Map([...moving].map((m) => [m, current(m)]));
  for (const m of moving) {
    const s = shift.get(m)!,
      at = along.get(m)!,
      line = lines.get(m)!,
      n = normals.get(m)!;
    // On the paved surface: the path's surface (half its narrower lane either side, as the outline
    // takes it in) stays inside the outline the unparted paths drew, where it was inside before.
    const half = Math.min(lanes[m.fromLane]!.widthM, lanes[m.toLane]!.widthM) / 2;
    const moved = result.get(m)!,
      movedNormals = vertexNormals(moved);
    const edge = (p: Vec2, normal: Vec2, side: number) => ({
      x: p.x + normal.x * half * side,
      y: p.y + normal.y * half * side,
    });
    if (outline.length >= 3)
      for (let k = 1; k < s.length - 1 && !failed.has(m); k++)
        for (const side of [-1, 1])
          if (
            Math.abs(s[k]!) > 1e-3 &&
            pointInPolygon(edge(line[k]!, n[k]!, side), outline, PART_PAVED_M) &&
            !pointInPolygon(edge(moved[k]!, movedNormals[k]!, side), outline, PART_PAVED_M)
          )
            failed.add(m);
    for (let k = 1; k < s.length; k++)
      if (
        Math.abs(s[k]!) > PART_MAX_M ||
        Math.abs(s[k]! - s[k - 1]!) > PART_SLOPE * (at[k]! - at[k - 1]!) + 1e-9
      ) {
        failed.add(m);
        break;
      }
  }
  const pathOf = (m: CMovement) => result.get(m) ?? m.polyline;
  // Bodies clear, and no other pair of the road nearer than before.
  for (const [a, b] of close)
    if (lineGap(pathOf(a), pathOf(b)) < BODY_M) [a, b].forEach((m) => failed.add(m));
  for (const [a, b] of beside) {
    if (!moving.has(a) && !moving.has(b)) continue;
    const before = lineGap(a.polyline, b.polyline);
    if (
      pathsIntersect(pathOf(a), pathOf(b)) ||
      lineGap(pathOf(a), pathOf(b)) < Math.min(before, partTarget(a, b)) - 0.05
    )
      [a, b].filter((m) => moving.has(m)).forEach((m) => failed.add(m));
  }
  // Nothing new at the node: no crossing, no body contact with another road's path.
  for (const m of moving)
    for (const other of all) {
      if (other === m || other.fromLane === m.fromLane) continue;
      const was = pathsIntersect(m.polyline, other.polyline);
      if (
        pathsIntersect(pathOf(m), pathOf(other)) !== was ||
        (!was &&
          lanes[other.fromLane]!.road !== lanes[m.fromLane]!.road &&
          !pathsNear(m.polyline, other.polyline, BODY_M) &&
          pathsNear(pathOf(m), pathOf(other), BODY_M))
      )
        failed.add(m);
    }
  if (failed.size) return [...failed];
  for (const m of moving) {
    m.polyline = result.get(m)!;
    m.cumulative = cumulativeLengths(m.polyline);
    m.lengthM = m.cumulative.at(-1)!;
  }
  return [];
}
