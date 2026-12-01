import { cumulativeLengths, distance, pointAtDistance, polylineLength } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { compile } from '../../network';
import { classRank } from '../../network/compile';
import {
  absorbJunctions,
  COMPACT_OUTER_M,
  COMPACT_RADIUS_M,
  fitRadius,
  legAngle,
  miniFit,
  MIN_RADIUS_M,
  planAt,
  seamM,
  siteOf,
  type RoundaboutFit,
} from './roundabout-fit';
import { isMiniRoundabout, MINI_ROUNDABOUT } from '../../network/junctions';
import { generateSignalProgram } from '../../network/signal-program';
import {
  allocateId,
  type City,
  type Command,
  type Node,
  type NodeId,
  type Road,
  type RoadId,
  type Roundabout,
} from '../../schema';
import { applyPatch, diffCity } from '../patch';
import { editRoad, withCrossings } from './road';
import {
  editTopology,
  nearestPointOnLine,
  newRoadNode,
  relocateConnectors,
  splitWithoutConnectors,
} from './topology';
import { mapConnectors, requireEntity, type CommandPatch } from './types';

function ringCentroid(ring: Road[], origin: Vec2): Vec2 {
  let area = 0;
  let x = 0;
  let y = 0;
  for (const { centerline } of ring) {
    for (let i = 1; i < centerline.length; i++) {
      const a = centerline[i - 1]!,
        b = centerline[i]!;
      const ax = a.x - origin.x,
        ay = a.y - origin.y;
      const bx = b.x - origin.x,
        by = b.y - origin.y;
      const cross = ax * by - ay * bx;
      area += cross;
      x += (ax + bx) * cross;
      y += (ay + by) * cross;
    }
  }
  if (area === 0) return origin;
  const offset = { x: x / (3 * area), y: y / (3 * area) };
  return Math.hypot(offset.x, offset.y) < 1e-8
    ? origin
    : { x: origin.x + offset.x, y: origin.y + offset.y };
}

/** The ring roads of a roundabout in order, checked to join in a cycle. */
function ringOf(city: City, center: Node): Road[] {
  const { roundabout } = center;
  if (!roundabout) throw new Error('Select the center of a built roundabout');
  const ring = roundabout.ringRoads.map((id) => {
    const road = city.roads[id];
    if (!road) throw new Error(`Roundabout ring road ${id} was deleted`);
    return road;
  });
  const ringNodes = new Set(ring.map((road) => road.from));
  for (const [i, road] of ring.entries()) {
    const next = ring[(i + 1) % ring.length]!;
    if (road.to !== next.from || ringNodes.size !== ring.length || road.from === center.id)
      throw new Error(`Roundabout ring roads ${road.id} and ${next.id} no longer join in a cycle`);
  }
  return ring;
}

/** TASK-389: the junction a removal leaves where no original was stored: priority to the
 * incoming roads of the highest class, then the most lanes; yield on the others. */
function priorityControl(incoming: Road[]): Required<Roundabout>['restore'] {
  const size = (road: Road) => classRank[road.roadClass] * 100 + road.lanes.length;
  const top = Math.max(...incoming.map(size));
  const minorRoads = incoming.filter((road) => size(road) < top).map((road) => road.id);
  return {
    control: minorRoads.length ? 'yield' : 'uncontrolled',
    signal: null,
    minorRoads,
    turnRules: [],
  };
}

function removeRoundabout(city: City, center: Node): CommandPatch {
  const { roundabout, ...junction } = center;
  const ring = ringOf(city, center);
  const ringNodes = new Set(ring.map((road) => road.from));

  const pos = ringCentroid(ring, center.pos);
  const roads = { ...city.roads };
  const nodes: City['nodes'] = {
    ...city.nodes,
    [center.id]: { ...junction, ...roundabout!.restore, pos },
  };
  for (const road of ring) delete roads[road.id];
  for (const id of ringNodes) delete nodes[id];
  const remaining = Object.values(roads);
  const legs = remaining.filter((road) => ringNodes.has(road.from) || ringNodes.has(road.to));
  const legIds = new Set(legs.map((road) => road.id));
  const replacements = new Map<string, string>();
  const roadsAt = new Map<string, Road[]>();
  for (const road of remaining) {
    for (const id of [road.from, road.to]) {
      const incident = roadsAt.get(id);
      if (incident) incident.push(road);
      else roadsAt.set(id, [road]);
    }
  }
  const restoredIncoming = new Map<string, string>();
  const visitedSeams = new Set<string>();

  const idNumber = (id: string) => Number(id.slice(2));
  const followsSplit = (road: Road, seamId: string) => {
    // splitRoad allocates the seam followed by one new road per direction.
    const offset = idNumber(road.id) - idNumber(seamId);
    return offset === 1 || offset === 2;
  };
  function sourceBeforeSplit(road: Road, seamId: string): string | undefined {
    // An inbound approach can have been split again between the outer endpoint and this seam.
    while (idNumber(road.id) > idNumber(seamId)) {
      if (!followsSplit(road, road.from)) return undefined;
      const predecessors: Road[] = roadsAt
        .get(road.from)!
        .filter(
          (other) =>
            other.to === road.from &&
            other.from !== road.to &&
            idNumber(other.id) < idNumber(road.id),
        );
      if (predecessors.length !== 1) return undefined;
      road = predecessors[0]!;
    }
    return road.id;
  }

  for (const leg of legs) {
    const inbound = ringNodes.has(leg.to);
    const seamId = inbound ? leg.from : leg.to;
    if (ringNodes.has(seamId) || seamId === center.id || visitedSeams.has(seamId)) continue;
    visitedSeams.add(seamId);
    const seam = nodes[seamId]!;
    const incident = roadsAt.get(seamId)!;
    const inner = incident.filter((road) => legIds.has(road.id));
    const outer = incident.filter((road) => !legIds.has(road.id));
    const entry = inner.find((part) => part.from === seamId && followsSplit(part, seamId));
    const incoming = outer
      .filter((road) => road.to === seamId)
      .map((road) => ({ road, originalId: sourceBeforeSplit(road, seamId) }))
      .filter(({ originalId }) => originalId !== undefined);
    if (entry && incoming.length === 1) restoredIncoming.set(incoming[0]!.originalId!, entry.id);

    if (
      seam.control !== 'uncontrolled' ||
      seam.signal ||
      seam.roundabout ||
      seam.turnRules.length ||
      seam.minorRoads.length ||
      inner.length !== outer.length ||
      inner.length > 2
    )
      continue;
    const pairs = inner.map((part) =>
      part.from === seamId
        ? part === entry && incoming.length === 1
          ? incoming[0]!.road
          : undefined
        : outer.find((road) => road.from === seamId && followsSplit(road, seamId)),
    );
    if (pairs.some((road) => !road) || new Set(pairs).size !== inner.length) continue;

    delete nodes[seamId];
    for (const [i, part] of inner.entries()) {
      const approach = pairs[i]!;
      const entering = part.from === seamId;
      const id = entering ? approach.id : part.id;
      const line = [...approach.centerline];
      if (!entering) line.reverse();
      if (nearestPointOnLine(line.at(-1)!, [line.at(-2)!, pos]).distance < 1e-8) line.pop();
      line.push(pos);
      if (!entering) line.reverse();
      const suffix = `@${seamId}`;
      const group = approach.streetGroupId;
      delete roads[part.id];
      delete roads[approach.id];
      roads[id] = {
        ...approach,
        id,
        from: entering ? approach.from : center.id,
        to: entering ? center.id : approach.to,
        centerline: line,
        streetGroupId: group?.endsWith(suffix) ? group.slice(0, -suffix.length) : group,
      };
      replacements.set(entering ? part.id : approach.id, id);
    }
  }

  // Keep approaches at edited seams and roads newly attached to the ring, without a leg's crossing
  // at the ring.
  for (const road of legs) {
    if (roads[road.id] !== road) continue;
    const from = ringNodes.has(road.from) ? center.id : road.from;
    const to = ringNodes.has(road.to) ? center.id : road.to;
    if (from === to) delete roads[road.id];
    else
      roads[road.id] = withCrossings(
        { ...road, from, to },
        from === road.from ? road.crossings?.start : undefined,
        to === road.to ? road.crossings?.end : undefined,
      );
  }
  if (!roundabout!.restore)
    nodes[center.id] = {
      ...nodes[center.id]!,
      ...priorityControl(Object.values(roads).filter((road) => road.to === center.id)),
    };
  for (const road of Object.values(roads)) {
    if (road.from !== center.id && road.to !== center.id) continue;
    const line = [...road.centerline];
    if (road.from === center.id) line[0] = pos;
    if (road.to === center.id) line[line.length - 1] = pos;
    roads[road.id] = { ...road, centerline: line };
  }

  // Restore controls against the surviving roads and remap far-end references from merges.
  const resolve = (id: string) => replacements.get(id) ?? id;
  for (const node of Object.values(nodes)) {
    const resolveIncoming = (id: string) =>
      resolve(node.id === center.id ? (restoredIncoming.get(id) ?? id) : id);
    const pairs = (pair: { from: string; to: string }) => ({
      ...pair,
      from: resolveIncoming(pair.from),
      to: resolve(pair.to),
    });
    const incident = ({ from, to }: { from: string; to: string }) =>
      roads[from]?.to === node.id && roads[to]?.from === node.id;
    const updated = {
      ...node,
      minorRoads: node.minorRoads.map(resolveIncoming).filter((id) => roads[id]?.to === node.id),
      turnRules: node.turnRules
        .map((rule) => ({ ...rule, ...pairs(rule) }))
        .filter(
          (rule) =>
            incident(rule) &&
            (rule.fromLane === undefined || rule.fromLane < roads[rule.from]!.lanes.length) &&
            (rule.toLane === undefined || rule.toLane < roads[rule.to]!.lanes.length),
        ),
      signal: node.signal && {
        ...node.signal,
        phases: node.signal.phases.map((phase) => ({
          ...phase,
          groups: phase.groups.map(pairs).filter(incident),
        })),
      },
    };
    if (JSON.stringify(updated) !== JSON.stringify(node)) nodes[node.id] = updated;
  }

  const draft = { ...city, nodes, roads };
  const patch: CommandPatch = { ...diffCity(city, draft), warnings: [] };
  mapConnectors(city, patch, (connector, ownerId) => {
    const road = roads[resolve(connector.roadId)];
    if (!road) {
      patch.warnings!.push({
        severity: 'warning',
        code: 'connector_removed',
        refs: [ownerId, connector.id, connector.roadId],
        message: `Removed connector ${connector.id} with road ${connector.roadId}`,
      });
      return null;
    }
    if (connector.lane < road.lanes.length) return connector;
    patch.warnings!.push({
      severity: 'warning',
      code: 'connector_lane_clamped',
      refs: [ownerId, connector.id, road.id],
      message: `Moved connector ${connector.id} to the outermost lane on ${road.id}`,
    });
    return { ...connector, lane: city.drivingSide === 'right' ? road.lanes.length - 1 : 0 };
  });
  return relocateConnectors(
    city,
    patch,
    Object.fromEntries([...replacements].map(([from, to]) => [from, [to]])),
  );
}

/** Builds the ring at a junction (TASK-049): one lane, legs as split from the approaches. */
function buildRoundabout(
  city: City,
  center: Node,
  radius: number,
  /** A rebuilt ring keeps the old ring's class, speed, access and name (TASK-389). */
  like: Road | undefined,
  /** TASK-389 (phase 3): the junctions `planAt` absorbs into the ring, and the stubs it keeps
   * whole as legs. */
  absorbed: readonly NodeId[],
  asIs: readonly RoadId[] = [],
): { city: City; warnings: NonNullable<CommandPatch['warnings']> } {
  const original = city;
  city = absorbJunctions(city, center.id, absorbed);
  const removed = Object.keys(original.roads).filter((id) => !city.roads[id]);
  const incident = Object.values(city.roads).filter(
    (r) => r.from === center.id || r.to === center.id,
  );
  if (incident.length < 3) throw new Error('A roundabout needs at least three approach roads');
  const busiest = incident
    .filter((r) => r.to === center.id)
    .sort(
      (a, b) =>
        b.lanes.length - a.lanes.length ||
        classRank[b.roadClass] - classRank[a.roadClass] ||
        a.id.localeCompare(b.id),
    )[0];
  if (!busiest) throw new Error('A roundabout needs an incoming approach');
  let draft = city;
  const warnings: NonNullable<CommandPatch['warnings']> = [];
  const split = new Set<string>();
  const halves: Record<RoadId, RoadId[]> = {};
  for (const original of incident) {
    if (split.has(original.id) || asIs.includes(original.id)) continue;
    const road = draft.roads[original.id]!;
    const length = polylineLength(road.centerline);
    const { patch, replacements } = splitWithoutConnectors(
      draft,
      road,
      road.to === center.id ? length - seamM(radius) : seamM(radius),
    );
    for (const id of Object.keys(patch.set.roads ?? {})) split.add(id);
    Object.assign(halves, replacements);
    draft = applyPatch(draft, patch);
  }
  draft = { ...draft, nodes: { ...draft.nodes }, roads: { ...draft.roads } };
  draft.nodes[center.id] = {
    ...center,
    control: 'uncontrolled',
    minorRoads: [],
    turnRules: [],
    signal: null,
  };
  const sign = city.drivingSide === 'right' ? -1 : 1;
  const legs = Object.values(draft.roads).filter((r) => r.from === center.id || r.to === center.id);
  const seams = legs.map((road) => {
    const incoming = road.to === center.id;
    const line = road.centerline,
      cumulative = cumulativeLengths(line);
    const outside = pointAtDistance(line, cumulative, incoming ? 0 : cumulative.at(-1)!);
    return {
      road,
      incoming,
      outside,
      radial: Math.atan2(outside.y - center.pos.y, outside.x - center.pos.x),
    };
  });
  const radials = seams.map((seam) => seam.radial);
  const endpoints = seams
    .map(({ road, incoming, outside, radial }) => {
      // TASK-389 (phase 3): each leg leans off its own arm's bearing, less where a neighbouring
      // arm is close.
      const toward = (incoming ? 1 : -1) * sign;
      const angle = radial + toward * legAngle(radials, radial, toward === 1 ? 1 : -1, radius);
      const pos = {
        x: center.pos.x + radius * Math.cos(angle),
        y: center.pos.y + radius * Math.sin(angle),
      };
      const id = allocateId(draft, 'n');
      draft.nodes[id] = {
        ...newRoadNode(pos, center.layer),
        id,
        control: incoming ? 'yield' : 'uncontrolled',
        minorRoads: incoming ? [road.id] : [],
      };
      draft.roads[road.id] = {
        ...road,
        from: incoming ? road.from : id,
        to: incoming ? id : road.to,
        // TASK-389: the legs keep the approach's lane offset, side by side from the seam.
        streetGroupId: null,
        centerline: incoming ? [outside, pos] : [pos, outside],
      };
      return { id, angle, road, incoming };
    })
    .sort((a, b) => sign * (a.angle - b.angle));
  for (let i = 0; i < endpoints.length; i++) {
    const a = endpoints[i]!,
      b = endpoints[(i + 1) % endpoints.length]!;
    let sweep = sign * (b.angle - a.angle);
    if (sweep <= 0) sweep += 2 * Math.PI;
    if (sweep * radius < 8 - 1e-6) throw new Error('Approaches are too close for this radius');
    const count = Math.max(4, Math.ceil((sweep * radius) / 2));
    const centerline = Array.from({ length: count + 1 }, (_, j) => {
      const angle = a.angle + (sign * sweep * j) / count;
      return {
        x: center.pos.x + radius * Math.cos(angle),
        y: center.pos.y + radius * Math.sin(angle),
      };
    });
    centerline[0] = draft.nodes[a.id]!.pos;
    centerline[count] = draft.nodes[b.id]!.pos;
    // A ring road joins two new ring nodes and moves no connector: added directly, without the
    // two compiles a topology edit spends relocating connectors (TASK-389).
    const id = allocateId(draft, 'r');
    draft.roads[id] = {
      id,
      from: a.id,
      to: b.id,
      centerline,
      lateralOffsetM: 0,
      lanes: [{ widthM: 3.5, allowed: ['car', 'van', 'truck', 'bus'] }],
      roadClass: like?.roadClass ?? busiest.roadClass,
      speedLimitMps: like?.speedLimitMps ?? 30 / 3.6,
      name: like ? like.name : 'Roundabout',
      ...(like?.access && { access: like.access }),
      streetGroupId: `roundabout:${center.id}:${i}`,
      provenance: { source: 'authored' },
    };
  }
  const ringRoads = Object.values(draft.roads)
    .filter((r) => r.streetGroupId?.startsWith(`roundabout:${center.id}:`))
    .map((r) => r.id);
  // Roadside parking on a removed road, a leg or an absorbed junction's road goes: a strip's
  // stations no longer match the road (TASK-389 phase 3).
  const relaid = new Set([
    ...removed,
    ...endpoints.map((e) => e.road.id),
    ...Object.values(original.roads)
      .filter((r) => absorbed.includes(r.from) || absorbed.includes(r.to))
      .map((r) => r.id),
  ]);
  for (const facility of Object.values(draft.parking ?? {})) {
    if (!facility.strip || !relaid.has(facility.strip.roadId)) continue;
    const parking = { ...draft.parking };
    delete parking[facility.id];
    draft = { ...draft, parking };
    warnings.push({
      severity: 'warning',
      code: 'parking_removed',
      refs: [facility.id, facility.strip.roadId],
      message: `Removed roadside parking ${facility.id} on ${facility.strip.roadId} for the roundabout`,
    });
  }
  // Connectors move only where one stands on a road the build changed or removed (each
  // relocation compiles the city twice).
  const changed = new Set([...removed, ...Object.keys(diffCity(original, draft).set.roads ?? {})]);
  const owners = [...Object.values(original.places), ...Object.values(original.parking ?? {})];
  if (
    original.transit ||
    owners.some((owner) => owner.connectors.some((c) => changed.has(c.roadId)))
  ) {
    const onCenter = Object.values(halves).flat();
    for (const id of removed) halves[id] = onCenter;
    const placed = relocateConnectors(original, diffCity(original, draft), halves);
    warnings.push(...(placed.warnings ?? []));
    draft = applyPatch(original, placed);
  }
  const { control, signal, minorRoads, turnRules } = center;
  draft.nodes[center.id] = {
    ...draft.nodes[center.id]!,
    roundabout: { radiusM: radius, ringRoads, restore: { control, signal, minorRoads, turnRules } },
  };
  return { city: draft, warnings };
}

/** TASK-389: one arm of a roundabout, the legs between its seam on the approach and the ring. */
interface ArmLegs {
  seam: NodeId;
  entry?: Road;
  exit?: Road;
}

/** The arms in ring order: legs at the ring's nodes, an entry and an exit sharing a seam. */
function armsOf(city: City, ring: Road[]): ArmLegs[] {
  const ringIds = new Set(ring.map((road) => road.id));
  const arms: ArmLegs[] = [];
  const roads = Object.values(city.roads).filter((road) => !ringIds.has(road.id));
  for (const { from: node } of ring)
    for (const leg of roads) {
      const entry = leg.to === node;
      if (!entry && leg.from !== node) continue;
      const seam = entry ? leg.from : leg.to;
      const side = entry ? 'entry' : 'exit';
      const arm = arms.find((a) => a.seam === seam && !a[side]);
      if (arm) arm[side] = leg;
      else arms.push({ seam, [side]: leg });
    }
  return arms;
}

export interface RoundaboutArm {
  entry: RoadId | null;
  exit: RoadId | null;
  entryLanes: number;
  exitLanes: number;
  /** At most two, and no more than the approach beyond the seam has. */
  maxEntryLanes: number;
  maxExitLanes: number;
  /** The legs' override at the ring; null where the default rule decides (an imported ring). */
  crossing: boolean | null;
  /** From the center toward the seam, radians (x east, y south). */
  bearing: number;
  name: string | null;
}

export interface RoundaboutLayout {
  radiusM: number;
  ringLanes: number;
  arms: RoundaboutArm[];
}

function describeArm(city: City, center: Node, { seam, entry, exit }: ArmLegs): RoundaboutArm {
  const others = Object.values(city.roads).filter(
    (road) => road !== entry && road !== exit && (road.from === seam || road.to === seam),
  );
  // The approach beyond the seam: a street (one road or a pair) the legs continue. Where the
  // legs end at a junction (an imported ring's arm), the legs are the approach.
  const street =
    others.length === 1 ||
    (others.length === 2 && others[0]!.from === others[1]!.to && others[0]!.to === others[1]!.from);
  const into = street ? others.find((road) => road.to === seam) : undefined;
  const out = street ? others.find((road) => road.from === seam) : undefined;
  const pos = city.nodes[seam]!.pos;
  const max = (leg: Road | undefined, outer: Road | undefined) =>
    leg ? Math.min(MAX_LEG_LANES, Math.max(1, outer?.lanes.length ?? leg.lanes.length)) : 0;
  return {
    entry: entry?.id ?? null,
    exit: exit?.id ?? null,
    entryLanes: entry?.lanes.length ?? 0,
    exitLanes: exit?.lanes.length ?? 0,
    maxEntryLanes: max(entry, into),
    maxExitLanes: max(exit, out),
    crossing: (entry ? entry.crossings?.end : exit!.crossings?.start) ?? null,
    bearing: Math.atan2(pos.y - center.pos.y, pos.x - center.pos.x),
    name: (into ?? out ?? entry ?? exit)!.name,
  };
}

/** TASK-389: what the inspector edits: the radius, the ring's lanes and each arm. An imported
 * ring is described as it would be adopted, without changing the city. */
export function roundaboutLayout(city: City, target: RoundaboutTarget): RoundaboutLayout {
  const { city: adopted, center } = resolveTarget(city, target);
  const ring = ringOf(adopted, center);
  return {
    radiusM: center.roundabout!.radiusM,
    ringLanes: Math.max(...ring.map((road) => road.lanes.length)),
    arms: armsOf(adopted, ring).map((arm) => describeArm(adopted, center, arm)),
  };
}

/** A roundabout by its center node, or by a road of its ring (an imported ring has no center
 * until its first edit adopts it). */
export type RoundaboutTarget = { nodeId: NodeId } | { ringRoadId: RoadId };

/**
 * TASK-389 (phase 2): imported roundabouts, recognised by shape: a closed cycle of three or more
 * one-way roads (none paired with an opposite road) in which each road continues into the next
 * within 30 degrees, so the ring turns inside its roads, not at its nodes, and whose nodes lie
 * between r and 2r from their centroid with r at most 100 m (a ring, not a block of one-way
 * streets or a car park loop). Rings already recorded on a center node are left out. Cached per
 * road collection.
 */
export function importedRings(city: City): Road[][] {
  let rings = ringCache.get(city.roads);
  if (rings) return rings;
  const roads = Object.values(city.roads);
  const groups = new Map<string, number>();
  for (const road of roads)
    if (road.streetGroupId)
      groups.set(road.streetGroupId, (groups.get(road.streetGroupId) ?? 0) + 1);
  const oneWay = (road: Road) => !road.streetGroupId || groups.get(road.streetGroupId) === 1;
  const leaving = new Map<NodeId, Road[]>();
  for (const road of roads) {
    const list = leaving.get(road.from);
    if (list) list.push(road);
    else leaving.set(road.from, [road]);
  }
  const recorded = new Set(
    Object.values(city.nodes).flatMap((node) => node.roundabout?.ringRoads ?? []),
  );
  const heading = (line: Vec2[], end: boolean) => {
    const [a, b] = end ? [line.at(-2)!, line.at(-1)!] : [line[0]!, line[1]!];
    return Math.atan2(b.y - a.y, b.x - a.x);
  };
  const seen = new Set<RoadId>();
  rings = [];
  for (const road of roads) {
    if (seen.has(road.id) || recorded.has(road.id) || !oneWay(road)) continue;
    const chain = [road];
    for (let step = 0; step < 40; step++) {
      const last = chain.at(-1)!;
      const h = heading(last.centerline, true);
      const next = (leaving.get(last.to) ?? []).filter(
        (r) =>
          r !== last &&
          oneWay(r) &&
          Math.cos(heading(r.centerline, false) - h) > Math.cos(Math.PI / 6),
      );
      if (next.length !== 1 || chain.includes(next[0]!)) {
        if (next[0] === road && chain.length >= 3 && !chain.some((r) => recorded.has(r.id))) {
          const centre = ringCentroid(chain, city.nodes[road.from]!.pos);
          const radii = chain.map((r) => distance(city.nodes[r.from]!.pos, centre));
          const max = Math.max(...radii);
          if (max <= 100 && max <= 2 * Math.min(...radii)) rings.push(chain);
        }
        for (const r of chain) seen.add(r.id);
        break;
      }
      chain.push(next[0]!);
    }
  }
  ringCache.set(city.roads, rings);
  return rings;
}
const ringCache = new WeakMap<City['roads'], Road[][]>();

/** The center and mean radius of a ring's centrelines. */
export function ringCircle(ring: Road[], city: City): { center: Vec2; radiusM: number } {
  const center = ringCentroid(ring, city.nodes[ring[0]!.from]!.pos);
  const points = ring.flatMap((road) => road.centerline);
  const radiusM = points.reduce((sum, p) => sum + distance(p, center), 0) / points.length;
  return { center, radiusM: Math.round(radiusM * 10) / 10 };
}

/**
 * The roundabout a command addresses, on `city` or on a copy that adopts an imported ring
 * (TASK-389 phase 2): a new center node at the ring's centroid, not joined to any road, with a
 * record of the ring roads in order and its mean radius, and no stored junction (`restore`).
 */
function resolveTarget(city: City, target: RoundaboutTarget): { city: City; center: Node } {
  if ('nodeId' in target) return { city, center: requireEntity(city.nodes, target.nodeId) };
  const road = requireEntity(city.roads, target.ringRoadId);
  const owner = Object.values(city.nodes).find((node) =>
    node.roundabout?.ringRoads.includes(road.id),
  );
  if (owner) return { city, center: owner };
  const ring = importedRings(city).find((r) => r.includes(road));
  if (!ring) throw new Error(`Road ${road.id} is not part of a roundabout ring`);
  const { center, radiusM } = ringCircle(ring, city);
  const draft = { ...city, nodes: { ...city.nodes } };
  const id = allocateId(draft, 'n');
  const layer = city.nodes[ring[0]!.from]!.layer;
  draft.nodes[id] = {
    ...newRoadNode(center, layer),
    id,
    roundabout: { radiusM, ringRoads: ring.map((r) => r.id) },
  };
  return { city: draft, center: draft.nodes[id]! };
}

const MAX_LEG_LANES = 2;
/** TASK-389 (phase 2): the smallest ring that takes a second lane: its inner edge stays 6.5 m
 * from the centre, beyond a car's turning circle; on smaller imported rings the lanes fold. */
const TWO_LANE_RADIUS_M = 10;

/**
 * TASK-389: lane pairs at the ring's nodes. On a one-lane ring every lane pair is allowed. On a
 * two-lane ring, as on a spiral-marked roundabout: an entry's single lane feeds both ring lanes,
 * two entry lanes feed the outer and inner ring lanes in order; every exit leaves from the outer
 * lane, which ends there; the inner lane continues and moves out to the outer lane at the last
 * ring node before an exit. Routing then puts a car bound for the first exit in the outer lane
 * and one bound for a later exit in the inner lane, which it leaves only for its next exit.
 */
function ringTurnRules(city: City, ring: Road[]): City {
  const ringIds = new Set(ring.map((road) => road.id));
  const legsAt = (node: NodeId) =>
    Object.values(city.roads).filter(
      (road) => !ringIds.has(road.id) && (road.from === node || road.to === node),
    );
  const nodes = { ...city.nodes };
  const provenance = { source: 'authored' as const };
  for (const out of ring) {
    const into = ring.find((road) => road.to === out.from)!;
    const legs = legsAt(out.from);
    const entries = legs.filter((road) => road.to === out.from);
    const exits = legs.filter((road) => road.from === out.from);
    const two = into.lanes.length === 2 && out.lanes.length === 2;
    const inner = city.drivingSide === 'right' ? 0 : 1;
    const exitAhead = legsAt(out.to).some((road) => road.from === out.to);
    const allowed = (from: Road, to: Road, a: number, b: number) => {
      if (!two) return true;
      if (from === into && to === out)
        return a === inner ? b === inner || exitAhead : b !== inner && !exits.length;
      if (from === into) return a !== inner;
      if (to === out) return from.lanes.length === 1 || a === b;
      return false;
    };
    nodes[out.from] = {
      ...nodes[out.from]!,
      turnRules: [into, ...entries].flatMap((from) =>
        [out, ...exits].flatMap((to) =>
          from.lanes.flatMap((_, fromLane) =>
            to.lanes.map((_, toLane) => ({
              from: from.id,
              to: to.id,
              fromLane,
              toLane,
              allowed: allowed(from, to, fromLane, toLane),
              provenance,
            })),
          ),
        ),
      ),
    };
  }
  return { ...city, nodes };
}

interface ArmSettings {
  arm: ArmLegs;
  entryLanes: number;
  exitLanes: number;
  crossing: boolean | null;
}

/** TASK-389: sets the ring's lanes, each arm's leg lanes and crossing, and the ring's lane pairs. */
function applyLayout(
  city: City,
  center: Node,
  ringLanes: number | null,
  settings: ArmSettings[],
  warnings: NonNullable<CommandPatch['warnings']>,
  rules = false,
): City {
  let draft = city;
  const setLanes = (id: RoadId, count: number, template?: Road['lanes'][number]) => {
    const road = draft.roads[id]!;
    if (road.lanes.length === count) return;
    rules = true;
    const lane = template ?? road.lanes.at(-1)!;
    const lanes = Array.from({ length: count }, (_, i) => road.lanes[i] ?? { ...lane });
    const patch = editRoad(draft, { kind: 'setRoadLanes', roadId: id, lanes });
    warnings.push(...(patch.warnings ?? []));
    draft = applyPatch(draft, patch);
  };
  const { ringRoads } = center.roundabout!;
  const ringLane = { widthM: 3.5, allowed: draft.roads[ringRoads[0]!]!.lanes[0]!.allowed };
  if (ringLanes !== null) for (const id of ringRoads) setLanes(id, ringLanes, ringLane);
  for (const { arm, entryLanes, exitLanes, crossing } of settings) {
    if (arm.entry) setLanes(arm.entry.id, entryLanes);
    if (arm.exit) setLanes(arm.exit.id, exitLanes);
    if (crossing === null) continue;
    const roads = { ...draft.roads };
    if (arm.entry) {
      const entry = roads[arm.entry.id]!;
      if (entry.crossings?.end !== crossing)
        roads[entry.id] = withCrossings(entry, entry.crossings?.start, crossing);
    }
    if (arm.exit) {
      const exit = roads[arm.exit.id]!;
      if (exit.crossings?.start !== crossing)
        roads[exit.id] = withCrossings(exit, crossing, exit.crossings?.end);
    }
    draft = { ...draft, roads };
  }
  // Lane pairs change only with lane counts, so a crossing edit on an imported ring keeps its
  // mapped turn rules.
  return rules
    ? ringTurnRules(
        draft,
        ringRoads.map((id) => draft.roads[id]!),
      )
    : draft;
}

function checkLanes(count: number, max: number, what: string) {
  if (!Number.isInteger(count) || count < 1 || count > max)
    throw new Error(`${what} must be ${max === 1 ? '1' : `1 to ${max}`}`);
}

const angleBetween = (a: number, b: number) =>
  Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/**
 * TASK-389: edits a roundabout. Lanes and crossings change the legs and ring in place; a new
 * radius or center rebuilds it (removal, then the junction moved, then a new ring), and each new
 * arm takes the settings of the old arm nearest its bearing.
 */
function edit(
  original: City,
  city: City,
  center: Node,
  command: Extract<Command, { kind: 'editRoundabout' }>,
): CommandPatch {
  const ring = ringOf(city, center);
  const record = center.roundabout!;
  const radius = command.radiusM ?? record.radiusM;
  const lanes = Math.max(...ring.map((road) => road.lanes.length));
  const ringLanes = command.ringLanes ?? lanes;
  if (command.ringLanes !== undefined && ringLanes !== 1 && ringLanes !== 2)
    throw new Error('A roundabout ring has 1 or 2 lanes');
  if (ringLanes === 2 && lanes < 2 && record.restore && radius < MIN_RADIUS_M)
    throw new Error(`A compact roundabout (under ${MIN_RADIUS_M} m) has one lane`);
  if (ringLanes === 2 && lanes < 2 && radius < TWO_LANE_RADIUS_M)
    throw new Error(
      `Two ring lanes need a radius of at least ${TWO_LANE_RADIUS_M} m (this ring has ${radius} m)`,
    );
  const arms = armsOf(city, ring);
  const target =
    command.arm &&
    arms.find(
      (arm) => arm.entry?.id === command.arm!.roadId || arm.exit?.id === command.arm!.roadId,
    );
  if (command.arm && !target)
    throw new Error(`Road ${command.arm.roadId} is not a leg of this roundabout`);
  let settings = arms.map((arm) => {
    const described = describeArm(city, center, arm);
    const change: Partial<NonNullable<typeof command.arm>> = arm === target ? command.arm! : {};
    const setting = {
      arm,
      bearing: described.bearing,
      entryLanes: change.entryLanes ?? described.entryLanes,
      exitLanes: change.exitLanes ?? described.exitLanes,
      crossing: change.crossing ?? described.crossing,
    };
    if (arm.entry && change.entryLanes !== undefined)
      checkLanes(setting.entryLanes, described.maxEntryLanes, 'Entry lanes');
    if (arm.exit && change.exitLanes !== undefined)
      checkLanes(setting.exitLanes, described.maxExitLanes, 'Exit lanes');
    const legs = [arm.entry, arm.exit].filter((leg) => leg !== undefined);
    const fast = legs.find((leg) => ['motorway', 'trunk', 'ramp'].includes(leg.roadClass));
    if (change.crossing && fast)
      throw new Error(`No walk crossing on ${fast.id}: a ${fast.roadClass} has none`);
    return setting;
  });
  const warnings: NonNullable<CommandPatch['warnings']> = [];
  let draft = city;
  const moved =
    command.pos !== undefined && (command.pos.x !== center.pos.x || command.pos.y !== center.pos.y);
  const rebuild = radius !== record.radiusM || moved;
  if (rebuild) {
    if (radius < COMPACT_RADIUS_M && command.radiusM === undefined)
      throw new Error(
        `Moving rebuilds the ring at least ${COMPACT_RADIUS_M} m in radius (this one is ${radius} m): set a radius first`,
      );
    const removal = removeRoundabout(city, center);
    warnings.push(...(removal.warnings ?? []));
    draft = applyPatch(city, removal);
    if (moved)
      draft = applyPatch(
        draft,
        editTopology(draft, { kind: 'moveNode', nodeId: center.id, pos: command.pos! }),
      );
    const plan = planFor(draft, center.id, radius, ringLanes);
    const built = buildRoundabout(
      draft,
      draft.nodes[center.id]!,
      radius,
      ring[0],
      plan.absorbed,
      plan.asIs,
    );
    warnings.push(...built.warnings);
    draft = built.city;
    const rebuilt = draft.nodes[center.id]!;
    settings = armsOf(draft, ringOf(draft, rebuilt)).map((arm) => {
      const described = describeArm(draft, rebuilt, arm);
      const old = settings.reduce((best, s) =>
        angleBetween(s.bearing, described.bearing) < angleBetween(best.bearing, described.bearing)
          ? s
          : best,
      );
      return {
        arm,
        bearing: described.bearing,
        entryLanes: Math.min(old.entryLanes || described.entryLanes, described.maxEntryLanes),
        exitLanes: Math.min(old.exitLanes || described.exitLanes, described.maxExitLanes),
        crossing: old.crossing,
      };
    });
  }
  // The ring's lanes change when asked, or on a rebuild (which starts from one lane); a mixed
  // imported ring keeps its lanes through other edits.
  const setRing = command.ringLanes !== undefined || rebuild ? Math.min(2, ringLanes) : null;
  draft = applyLayout(draft, draft.nodes[center.id]!, setRing, settings, warnings, rebuild);
  return { ...diffCity(original, draft), warnings };
}

/** The roads of every ring, recorded or imported, whose nodes a new ring never absorbs. */
function ringRoadIds(city: City): Set<RoadId> {
  return new Set([
    ...Object.values(city.nodes).flatMap((node) => node.roundabout?.ringRoads ?? []),
    ...importedRings(city).flatMap((ring) => ring.map((road) => road.id)),
  ]);
}

/** TASK-389 (phase 3): the radii a new ring at a junction can take (the Roundabout tool's live
 * limit and auto-fit). */
export function roundaboutFit(city: City, nodeId: NodeId, lanes = 1): RoundaboutFit {
  return fitRadius(siteOf(city, nodeId, ringRoadIds(city)), lanes);
}

/** Checks a ring of `radius` at the node and returns the junctions it absorbs; refuses with the
 * reason and the largest radius that fits. */
function planFor(city: City, nodeId: NodeId, radius: number, lanes: number) {
  const site = siteOf(city, nodeId, ringRoadIds(city));
  if (!Number.isFinite(radius) || radius < site.minM)
    throw new Error(
      site.standardWhy
        ? `Roundabout radius must be at least ${site.minM} m (${site.standardWhy})`
        : `Roundabout radius must be at least ${site.minM} m (a compact ring, ${COMPACT_OUTER_M} m to its outer edge)`,
    );
  const plan = planAt(site, radius, lanes);
  if (plan.ok) return plan;
  const fit = fitRadius(site, lanes);
  throw new Error(
    `A ${radius} m ring does not fit here: ${plan.limit}${fit.maxM !== null ? `; the largest that fits is ${fit.maxM} m` : ''}`,
  );
}

/** TASK-395: whether a mini-roundabout can go at a junction (`miniFit`). */
export function miniRoundaboutFit(city: City, nodeId: NodeId) {
  return miniFit(city, nodeId, ringRoadIds(city));
}

/** TASK-395: the junction made a mini-roundabout: the node flag of TASK-269 on a `yield` node
 * where every entry gives way; a signal goes, turn rules stay. */
function markMini(city: City, nodeId: NodeId): City {
  const fit = miniRoundaboutFit(city, nodeId);
  if (!fit.ok) throw new Error(`No mini-roundabout here: ${fit.reason}`);
  const node = city.nodes[nodeId]!;
  const inferred = node.provenance.inferred ?? [];
  const minorRoads = Object.values(city.roads)
    .filter((road) => road.to === nodeId)
    .map((road) => road.id);
  return {
    ...city,
    nodes: {
      ...city.nodes,
      [nodeId]: {
        ...node,
        control: 'yield',
        signal: null,
        minorRoads,
        provenance: {
          ...node.provenance,
          inferred: inferred.includes(MINI_ROUNDABOUT) ? inferred : [...inferred, MINI_ROUNDABOUT],
        },
      },
    },
  };
}

/** TASK-395: a mini-roundabout taken out: the flag goes and the junction gives priority to the
 * bigger road (TASK-389's rule for a ring removed without a stored junction). */
function unmarkMini(city: City, node: Node): City {
  const { inferred, ...provenance } = node.provenance;
  const rest = inferred!.filter((name) => name !== MINI_ROUNDABOUT);
  const { control, minorRoads } = priorityControl(
    Object.values(city.roads).filter((road) => road.to === node.id),
  );
  return {
    ...city,
    nodes: {
      ...city.nodes,
      [node.id]: {
        ...node,
        control,
        minorRoads,
        provenance: rest.length ? { ...provenance, inferred: rest } : provenance,
      },
    },
  };
}

export function editRoundabout(
  city: City,
  command: Extract<
    Command,
    { kind: 'addRoundabout' | 'addMiniRoundabout' | 'removeRoundabout' | 'editRoundabout' }
  >,
): CommandPatch {
  const plain = command.nodeId !== undefined ? city.nodes[command.nodeId] : undefined;
  if (command.kind === 'removeRoundabout' && plain && isMiniRoundabout(plain))
    return { ...diffCity(city, unmarkMini(city, plain)), warnings: [] };
  if (command.kind === 'addMiniRoundabout') {
    if (plain && isMiniRoundabout(plain))
      throw new Error('This junction is already a mini-roundabout');
    if (plain && !plain.roundabout)
      return { ...diffCity(city, markMini(city, plain.id)), warnings: [] };
    // A ring replaced: removed (its stored junction or the priority rule), then marked.
    const { city: adopted, center } = resolveTarget(
      city,
      command.nodeId !== undefined
        ? { nodeId: command.nodeId }
        : { ringRoadId: command.ringRoadId! },
    );
    const removal = removeRoundabout(adopted, center);
    const marked = markMini(applyPatch(adopted, removal), center.id);
    return { ...diffCity(city, marked), warnings: removal.warnings ?? [] };
  }
  if (command.kind !== 'addRoundabout') {
    const { city: adopted, center } = resolveTarget(
      city,
      command.nodeId !== undefined
        ? { nodeId: command.nodeId }
        : { ringRoadId: command.ringRoadId! },
    );
    if (!center.roundabout) throw new Error('Select the center of a built roundabout');
    if (command.kind === 'editRoundabout') return edit(city, adopted, center, command);
    const removal = removeRoundabout(adopted, center);
    let removed = applyPatch(adopted, removal);
    // An imported ring with signalised entries leaves a signalised junction (TASK-389 phase 2).
    const signalled = center.roundabout.ringRoads.some(
      (id) => adopted.nodes[adopted.roads[id]!.from]!.control === 'signal',
    );
    if (!center.roundabout.restore && signalled) {
      const compiled = compile(removed);
      if (!compiled.ok) throw new Error('Removing this ring leaves an invalid city');
      const junction = removed.nodes[center.id]!;
      const incoming = Object.values(removed.roads).filter((r) => r.to === center.id).length;
      const signal = generateSignalProgram(removed, junction, incoming, compiled.compiled, []);
      removed = {
        ...removed,
        nodes: {
          ...removed.nodes,
          [center.id]: { ...junction, control: 'signal', signal, minorRoads: [] },
        },
      };
    }
    return { ...diffCity(city, removed), warnings: removal.warnings ?? [] };
  }
  const center = requireEntity(city.nodes, command.nodeId);
  if (center.roundabout) throw new Error('This junction is already a roundabout');
  const plan = planFor(city, center.id, command.radiusM, 1);
  const { city: built, warnings } = buildRoundabout(
    city,
    center,
    command.radiusM,
    undefined,
    plan.absorbed,
    plan.asIs,
  );
  const rebuilt = built.nodes[center.id]!;
  const settings = armsOf(built, ringOf(built, rebuilt)).map((arm) => ({
    arm,
    entryLanes: Math.min(MAX_LEG_LANES, arm.entry?.lanes.length ?? 0),
    exitLanes: Math.min(MAX_LEG_LANES, arm.exit?.lanes.length ?? 0),
    crossing: true,
  }));
  const draft = applyLayout(built, rebuilt, 1, settings, warnings);
  return { ...diffCity(city, draft), warnings };
}
