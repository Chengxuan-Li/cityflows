import { distance, polylineLength, segmentDistance, segmentsIntersect } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { classRank } from '../../network/compile';
import type { City, NodeId, Road, RoadId } from '../../schema';
import { cityMarkingTheme } from '../../schema/marking-theme';
import { nearestPointOnLine } from './topology';

// TASK-389 phase 3: where a roundabout fits at a junction, and how big. A ring of radius r splits
// each approach at `seamM(r)` from the centre and needs 15 m more of it (10 m for a compact ring); its carriageway and a kerb keep clear
// of buildings; neighbouring arms leave 8 m of ring between their legs. A short approach whose far
// end is a simple junction is absorbed: that junction's roads become arms of the roundabout.

/** The standard ring, and the compact ring (one lane, mountable apron; German compact guidance)
 * allowed where no arm is a motorway or trunk road. */
export const MIN_RADIUS_M = 20;
/** A compact ring's least outer radius (to the outer edge of its one 3.5 m lane), and the
 * centreline radius that gives it. */
export const COMPACT_OUTER_M = 13;
export const COMPACT_RADIUS_M = COMPACT_OUTER_M - 1.75;
const MAX_RADIUS_M = 60;
/** Where a ring splits an approach, from the centre: 2r, so each leg is r long; a compact ring's
 * legs are 15 m (room for a crossing set back a car length once the junctions take their
 * setbacks), with 10 m of approach beyond. */
const COMPACT_LEG_M = 15;
const COMPACT_BEYOND_M = 10;
export const seamM = (radius: number) =>
  radius < MIN_RADIUS_M ? radius + COMPACT_LEG_M : 2 * radius;
const STEP_M = 0.5;
/** A kerb beyond the ring's carriageway that a building may not reach into. */
export const KERB_M = 1.5;
/** The ring between two arms' legs, and the angle a leg may lean off its arm's bearing. */
const RING_GAP_M = 8;
export const LEG_ANGLE = 0.22;
const ownLean = (radius: number) => RING_GAP_M / (2 * radius);
/** An absorbed junction stands at least this far inside the seams. */
const ABSORB_MARGIN_M = 5;
/** How far a stub to a dead end must reach beyond the ring to stay as a leg. */
const STUB_LEG_M = 8;
/** An absorbed junction brings at most this many arms of its own (a T-junction or a bend). */
const ABSORB_ARMS = 2;
const arms = (node: NodeId, roads: Road[]) =>
  new Set(roads.map((road) => (road.from === node ? road.to : road.from))).size;

const compass = [
  'east',
  'south-east',
  'south',
  'south-west',
  'west',
  'north-west',
  'north',
  'north-east',
];
const side = (from: Vec2, to: Vec2) =>
  compass[(Math.round(Math.atan2(to.y - from.y, to.x - from.x) / (Math.PI / 4)) + 8) % 8]!;

/** A road as a path outward from the centre. */
interface Arm {
  road: Road;
  line: Vec2[];
  lengthM: number;
  /** It runs toward the centre. */
  inbound: boolean;
}

interface Far {
  node: NodeId;
  /** From the centre. */
  distanceM: number;
  /** Why the far junction cannot be absorbed; null if it can. */
  blocked: string | null;
  /** Its own roads, as paths outward from the centre through it. */
  arms: Arm[];
}

export interface Site {
  center: Vec2;
  incident: Arm[];
  far: Map<RoadId, Far>;
  buildings: { near: number; far: number; at: Vec2; ring: Vec2[] }[];
  /** Rail and tram tracks at the junction's grade: the ring would cut them. */
  tracks: { near: number; at: Vec2; kind: string }[];
  minM: number;
  /** Why the compact minimum does not apply (a motorway or trunk arm). */
  standardWhy: string | null;
}

const outward = (road: Road, from: NodeId) =>
  road.from === from ? road.centerline : [...road.centerline].reverse();

/** Everything the fit needs about a junction, computed once (`ringRoads`: imported rings' roads,
 * whose nodes are never absorbed). */
export function siteOf(city: City, centerId: NodeId, ringRoads: ReadonlySet<RoadId>): Site {
  const center = city.nodes[centerId]!;
  const roadsAt = (id: NodeId) =>
    Object.values(city.roads).filter((road) => road.from === id || road.to === id);
  const incident = roadsAt(centerId).map((road) => {
    const line = outward(road, centerId);
    return { road, line, lengthM: polylineLength(line), inbound: road.to === centerId };
  });
  const groups = new Set(Object.values(city.junctionGroups ?? {}).flatMap((g) => g.nodes));
  const far = new Map<RoadId, Far>();
  for (const { road, line } of incident) {
    const node = city.nodes[road.from === centerId ? road.to : road.from]!;
    const own = roadsAt(node.id).filter((r) => r.from !== centerId && r.to !== centerId);
    const blocked =
      node.control === 'signal'
        ? `a signalised junction (${node.id})`
        : groups.has(node.id)
          ? `a junction group (${node.id})`
          : node.roundabout || own.some((r) => ringRoads.has(r.id))
            ? `a roundabout (${node.id})`
            : own.length === 0
              ? `a dead end (${node.id})`
              : arms(node.id, own) > ABSORB_ARMS
                ? `a junction of ${arms(node.id, own) + 1} arms (${node.id})`
                : null;
    far.set(road.id, {
      node: node.id,
      distanceM: distance(node.pos, center.pos),
      blocked,
      arms: own.map((r) => {
        const path = [...line, ...outward(r, node.id).slice(1)];
        return { road: r, line: path, lengthM: polylineLength(path), inbound: r.to === node.id };
      }),
    });
  }
  const buildings = (city.context?.features ?? []).flatMap((feature) => {
    if (feature.kind !== 'area' || feature.class !== 'building') return [];
    const ring = feature.rings[0]!;
    let near = Infinity,
      farthest = 0,
      at = ring[0]!;
    let inside = false;
    for (const [i, p] of ring.entries()) {
      const q = ring[(i + 1) % ring.length]!;
      const { pos, distance: d } = nearestPointOnLine(center.pos, [p, q]);
      if (d < near) [near, at] = [d, pos];
      farthest = Math.max(farthest, distance(p, center.pos));
      if (
        p.y > center.pos.y !== q.y > center.pos.y &&
        center.pos.x < ((q.x - p.x) * (center.pos.y - p.y)) / (q.y - p.y) + p.x
      )
        inside = !inside;
    }
    return near > 2 * MAX_RADIUS_M + 20
      ? []
      : [{ near: inside ? 0 : near, far: farthest, at, ring }];
  });
  const tracks = Object.values(city.rail?.tracks ?? {}).flatMap((track) => {
    if (track.bridge || track.tunnel || track.layer !== center.layer) return [];
    const { pos, distance: near } = nearestPointOnLine(center.pos, track.line);
    return near > MAX_RADIUS_M + 10 ? [] : [{ near, at: pos, kind: track.kind }];
  });
  const fast = incident.find(({ road }) => classRank[road.roadClass] >= classRank.trunk);
  return {
    center: center.pos,
    incident,
    far,
    buildings,
    tracks,
    minM: fast ? MIN_RADIUS_M : COMPACT_RADIUS_M,
    standardWhy: fast ? `${fast.road.id} is a ${fast.road.roadClass} road` : null,
  };
}

/** Where an arm's path is 2r from the centre (its seam), as a bearing from the centre. */
function seamPoint(arm: Arm, radius: number): Vec2 {
  let travelled = 0;
  let point = arm.line.at(-1)!;
  for (let i = 1; i < arm.line.length; i++) {
    const a = arm.line[i - 1]!,
      b = arm.line[i]!;
    const step = distance(a, b);
    if (travelled + step >= seamM(radius)) {
      const t = (seamM(radius) - travelled) / step;
      point = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      break;
    }
    travelled += step;
  }
  return point;
}

function bearing(site: Site, arm: Arm, radius: number): number {
  const point = seamPoint(arm, radius);
  return Math.atan2(point.y - site.center.y, point.x - site.center.x);
}

/** How far a leg on an arm at `radial` may lean toward its neighbour on that side (+1: toward
 * larger bearings), keeping `RING_GAP_M` of ring to that neighbour's leg. */
export function legAngle(
  radials: readonly number[],
  radial: number,
  toward: 1 | -1,
  radius: number,
) {
  let gap = 2 * Math.PI;
  for (const other of radials) {
    let d = toward * (other - radial);
    d = ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    if (d > 1e-3) gap = Math.min(gap, d);
  }
  // An arm's own exit and entry also keep `RING_GAP_M` of ring between them (on a compact ring
  // that leans its legs farther than `LEG_ANGLE`).
  return Math.min(Math.max(LEG_ANGLE, ownLean(radius)), (gap * radius - RING_GAP_M) / (2 * radius));
}

export type Plan =
  | { ok: true; absorbed: NodeId[]; asIs: RoadId[]; radials: number[] }
  | { ok: false; limit: string };

/** Whether a ring of `radius` fits, and the junctions it absorbs; else what stops it. */
export function planAt(site: Site, radius: number, lanes = 1): Plan {
  const halfWidth = (lanes * 3.5) / 2;
  const needM = seamM(radius) + (radius < MIN_RADIUS_M ? COMPACT_BEYOND_M : 15);
  const absorbed = new Set<NodeId>();
  const asIs: RoadId[] = [];
  const arms: Arm[] = [];
  for (const arm of site.incident) {
    if (arm.lengthM > needM) {
      arms.push(arm);
      continue;
    }
    const far = site.far.get(arm.road.id)!;
    // A short stub to a dead end (a driveway, a cul-de-sac) stays whole as its own leg.
    if (!far.arms.length && arm.lengthM > radius + STUB_LEG_M) {
      arms.push(arm);
      asIs.push(arm.road.id);
      continue;
    }
    if (far.blocked)
      return {
        ok: false,
        limit: `arm ${arm.road.id} is ${Math.round(arm.lengthM)} m to ${far.blocked}`,
      };
    // Its roads must leave the ring beyond it, or their legs would share the road to it.
    if (far.distanceM + ABSORB_MARGIN_M > seamM(radius))
      return {
        ok: false,
        limit: `arm ${arm.road.id} is ${Math.round(arm.lengthM)} m to ${far.node}, outside a ${radius} m ring's legs`,
      };
    const short = far.arms.find((a) => a.lengthM <= needM);
    if (short)
      return {
        ok: false,
        limit: `arm ${arm.road.id} and ${short.road.id} beyond ${far.node} are ${Math.round(short.lengthM)} m`,
      };
    if (!absorbed.has(far.node)) arms.push(...far.arms);
    absorbed.add(far.node);
  }
  // A road between the centre and an absorbed junction disappears with it.
  const kept = arms.filter(({ road }) => !(absorbed.has(road.from) && absorbed.has(road.to)));
  if (kept.length < 3) return { ok: false, limit: 'fewer than three approach roads' };
  for (const building of site.buildings)
    if (building.near < radius + halfWidth + KERB_M && building.far > radius - halfWidth)
      return {
        ok: false,
        limit: `building ${Math.round(building.near)} m ${side(site.center, building.at)}`,
      };
  // The legs and splitter islands, from the ring to each seam, keep their kerb clear too: a
  // corridor as wide as the street's two directions.
  for (const arm of kept) {
    const seam = seamPoint(arm, radius);
    const heading = Math.atan2(seam.y - site.center.y, seam.x - site.center.x);
    const start = {
      x: site.center.x + (radius + halfWidth) * Math.cos(heading),
      y: site.center.y + (radius + halfWidth) * Math.sin(heading),
    };
    const reach = arm.road.lanes.reduce((sum, lane) => sum + lane.widthM, 0) + KERB_M;
    for (const building of site.buildings) {
      if (building.near > seamM(radius) + reach) continue;
      const ring = building.ring;
      const clear = ring.every((p, i) => {
        const q = ring[(i + 1) % ring.length]!;
        // Two segments' distance: the least of each end's to the other, unless they cross.
        return (
          !segmentsIntersect(start, seam, p, q) &&
          Math.min(
            segmentDistance(p, start, seam),
            segmentDistance(q, start, seam),
            segmentDistance(start, p, q),
            segmentDistance(seam, p, q),
          ) >= reach
        );
      });
      if (!clear)
        return {
          ok: false,
          limit: `building beside arm ${arm.road.id}'s legs`,
        };
    }
  }
  for (const track of site.tracks)
    if (track.near < radius + halfWidth + KERB_M)
      return {
        ok: false,
        limit: `${track.kind} tracks ${Math.round(track.near)} m ${side(site.center, track.at)}`,
      };
  const radials = kept.map((arm) => bearing(site, arm, radius));
  // Two roads into (or out of) the ring along one bearing would share a ring node.
  for (const [i, a] of kept.entries())
    for (const [j, b] of kept.entries()) {
      if (j <= i || Math.abs(radials[i]! - radials[j]!) > 1e-3 || a.inbound !== b.inbound) continue;
      return { ok: false, limit: `arms ${a.road.id} and ${b.road.id} leave along one bearing` };
    }
  for (const [i, radial] of radials.entries()) {
    if (legAngle(radials, radial, 1, radius) >= ownLean(radius) - 1e-9) continue;
    // The neighbour on the side of larger bearings.
    const gap = (j: number) =>
      (((radials[j]! - radial) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const next = kept
      .map((arm, j) => ({ arm, d: gap(j) }))
      .filter(({ d }) => d > 1e-3)
      .sort((a, b) => a.d - b.d)[0];
    return {
      ok: false,
      limit: `arms ${kept[i]!.road.id} and ${next?.arm.road.id} meet at too sharp an angle`,
    };
  }
  return { ok: true, absorbed: [...absorbed], asIs, radials };
}

export interface RoundaboutFit {
  minM: number;
  /** The largest radius that fits, in `STEP_M` steps; null where none does. */
  maxM: number | null;
  /** What stops a larger ring (or any ring, where none fits). */
  limit: string;
}

/** The radii that fit at a junction: from its minimum up to the largest that clears its arms,
 * buildings and arm spacing. */
export function fitRadius(site: Site, lanes = 1): RoundaboutFit {
  let blocker = 'arms longer than a 60 m ring needs';
  const radii: number[] = [];
  for (let r = MAX_RADIUS_M; r > site.minM + 1e-9; r -= STEP_M) radii.push(r);
  for (const r of [...radii, site.minM]) {
    const plan = planAt(site, r, lanes);
    if (plan.ok) return { minM: site.minM, maxM: r, limit: blocker };
    blocker = plan.limit;
  }
  return { minM: site.minM, maxM: null, limit: blocker };
}

/**
 * Merges absorbed junctions into the centre: the roads between them go, each absorbed junction's
 * own roads run on to the centre (their line extended through the junction), and the junction
 * goes. Its control goes with it (it was neither signalised nor grouped).
 */
export function absorbJunctions(city: City, centerId: NodeId, absorbed: readonly NodeId[]): City {
  if (!absorbed.length) return city;
  const set = new Set(absorbed);
  const center = city.nodes[centerId]!;
  const roads = { ...city.roads };
  const nodes = { ...city.nodes };
  for (const road of Object.values(city.roads)) {
    const touches = set.has(road.from) || set.has(road.to);
    if (!touches) continue;
    const links =
      road.from === centerId || road.to === centerId || (set.has(road.from) && set.has(road.to));
    if (links) {
      delete roads[road.id];
      continue;
    }
    const via = set.has(road.from) ? road.from : road.to;
    const pos = city.nodes[via]!.pos;
    roads[road.id] =
      road.from === via
        ? { ...road, from: centerId, centerline: [center.pos, pos, ...road.centerline.slice(1)] }
        : { ...road, to: centerId, centerline: [...road.centerline.slice(0, -1), pos, center.pos] };
  }
  for (const id of absorbed) delete nodes[id];
  const removed = (id: RoadId) => !roads[id];
  // References to removed roads (the far ends' rules, minor roads and signal groups).
  for (const node of Object.values(nodes)) {
    const turnRules = node.turnRules.filter((r) => !removed(r.from) && !removed(r.to));
    const minorRoads = node.minorRoads.filter((id) => !removed(id));
    if (turnRules.length !== node.turnRules.length || minorRoads.length !== node.minorRoads.length)
      nodes[node.id] = { ...node, turnRules, minorRoads };
  }
  return { ...city, roads, nodes };
}

/** TASK-395: the fastest signed speed on a mini-roundabout's arms: 30 mph under the UK theme
 * (DMRB CD 116, mini-roundabouts), 50 km/h elsewhere (FGSV, Merkblatt für die Anlage von
 * Kreisverkehren: the Minikreisverkehr is a built-up-area junction). */
const MINI_MAX_MPS = { uk: (30 * 1609.344) / 3600, other: 50 / 3.6 };
/** The most lanes an arm's road may have in one direction: a mini-roundabout is a junction of
 * ordinary streets (a lead default). */
const MINI_MAX_LANES = 2;
/** A tram or rail track this near the node runs through the junction a mini-roundabout paints. */
const MINI_TRACK_M = 10;

/**
 * TASK-395: whether a mini-roundabout can go at a junction: three or four arms, none a motorway,
 * trunk road or ramp, nor with more than two lanes a direction, nor faster than the limit above, at no rail or tram track, not a member of a
 * junction group (its members keep one control) and not on a ring. No new road is built, so no
 * building or arm length limits it. Returns the reason where it cannot.
 */
export function miniFit(
  city: City,
  nodeId: NodeId,
  ringRoads: ReadonlySet<RoadId>,
): { ok: true } | { ok: false; reason: string } {
  const node = city.nodes[nodeId]!;
  const refuse = (reason: string) => ({ ok: false as const, reason });
  const group = Object.values(city.junctionGroups ?? {}).find((g) => g.nodes.includes(nodeId));
  if (group) return refuse(`${nodeId} is in junction group ${group.id}: take it out first`);
  const incident = Object.values(city.roads).filter(
    (road) => road.from === nodeId || road.to === nodeId,
  );
  if (incident.some((road) => ringRoads.has(road.id))) return refuse(`${nodeId} is on a ring`);
  const count = arms(nodeId, incident);
  if (count < 3 || count > 4)
    return refuse(`a mini-roundabout has three or four arms (${nodeId} has ${count})`);
  const fast = incident.find((road) => ['motorway', 'trunk', 'ramp'].includes(road.roadClass));
  if (fast) return refuse(`${fast.id} is a ${fast.roadClass}`);
  const wide = incident.find((road) => road.lanes.length > MINI_MAX_LANES);
  if (wide) return refuse(`${wide.id} has ${wide.lanes.length} lanes (${MINI_MAX_LANES} at most)`);
  const uk = cityMarkingTheme(city) === 'uk';
  const limit = uk ? MINI_MAX_MPS.uk : MINI_MAX_MPS.other;
  const speeding = incident.find((road) => road.speedLimitMps > limit + 0.01);
  if (speeding)
    return refuse(
      uk
        ? `${speeding.id} is ${Math.round(speeding.speedLimitMps * 2.23694)} mph (30 mph at most)`
        : `${speeding.id} is ${Math.round(speeding.speedLimitMps * 3.6)} km/h (50 km/h at most)`,
    );
  for (const track of Object.values(city.rail?.tracks ?? {})) {
    if (track.bridge || track.tunnel || track.layer !== node.layer) continue;
    const { distance: near } = nearestPointOnLine(node.pos, track.line);
    if (near < MINI_TRACK_M) return refuse(`${track.kind} tracks ${Math.round(near)} m away`);
  }
  if (!incident.some((road) => road.to === nodeId)) return refuse(`no road enters ${nodeId}`);
  return { ok: true };
}
