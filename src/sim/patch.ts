import { headingAtDistance, pointAtDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CLane, CMovement, CompiledCity } from '../network';
import type { Route } from '../routing';
import { vehicleClasses, type VehicleClass } from '../schema';
import { zoneReach } from '../network/zones';

/**
 * What a patch changes. `sameRoads`: `after` keeps `before`'s roads (`keepRoads`, a moved walk
 * detail), its lanes, movements, roads, connectors and nodes but their signals' walk phases the
 * same objects: nothing compared here changes, and every part keeps its index (TASK-523: worked
 * out anyway, the comparison cost the Lübeck region's worker 0.1 GB a move).
 */
export function patchChanges(before: CompiledCity, after: CompiledCity, sameRoads = false) {
  const map = (items: { id: string }[], index: Map<string, number>) =>
    items.map(({ id }) => index.get(id) ?? -1);
  const lanes = map(before.lanes, after.index.lane);
  const movements = map(before.movements, after.index.movement);
  const roads = map(before.roads, after.index.road);
  const connectors = map(before.connectors, after.index.connector);
  if (sameRoads) {
    const kept = (mapped: number[]) => mapped.every((idx, i) => idx === i);
    return {
      lanes,
      movements,
      roads,
      connectors,
      changedNodes: new Set<number>(),
      changedRoads: new Set<number>(),
      accessChangedRoads: new Set<number>(),
      identity: kept(lanes) && kept(movements) && kept(roads) && kept(connectors),
    };
  }
  const sameMovements = (old: number[], next: number[]) =>
    old.length === next.length && old.every((idx, i) => movements[idx] === next[i]);
  const changedNodes = new Set<number>();
  for (const node of after.nodes) {
    const old = before.index.node.get(node.id);
    const previous = old === undefined ? undefined : before.nodes[old]!;
    if (
      !previous ||
      previous.control !== node.control ||
      !sameMovements(previous.movements, node.movements) ||
      previous.movements.some((idx) => {
        const a = before.movements[idx]!;
        const b = after.movements[movements[idx]!]!;
        return (
          a.priority !== b.priority ||
          a.neverGreen !== b.neverGreen ||
          a.turnOnRed !== b.turnOnRed ||
          !sameMovements(a.conflicts, b.conflicts) ||
          a.conflictZones.some(
            ([start, end], i) => start !== b.conflictZones[i]![0] || end !== b.conflictZones[i]![1],
          )
        );
      })
    )
      changedNodes.add(node.idx);
  }
  const changedRoads = new Set<number>();
  const accessChangedRoads = new Set<number>();
  // TASK-294: the zones whose trips may use each zone; a change there changes its roads' access.
  const usedBy = (city: CompiledCity) =>
    vehicleClasses.map((_, kind) => {
      const reach = zoneReach(city, kind);
      const by = new Map<number, string>();
      reach.forEach((zones, z) => zones.forEach((y) => by.set(y, `${by.get(y) ?? ''},${z}`)));
      return by;
    });
  const usedBefore = usedBy(before),
    usedAfter = usedBy(after);
  for (const road of before.roads) {
    const next = roads[road.idx]!;
    const replacement = after.roads[next];
    const accessChanged =
      replacement &&
      (road.access.some((rule, kind) => rule !== replacement.access[kind]) ||
        road.zone.some(
          (zone, kind) =>
            zone !== replacement.zone[kind] ||
            usedBefore[kind]!.get(zone) !== usedAfter[kind]!.get(zone),
        ));
    if (accessChanged) accessChangedRoads.add(road.idx);
    if (
      !replacement ||
      changedNodes.has(replacement.from) ||
      changedNodes.has(replacement.to) ||
      road.speedLimitMps !== replacement.speedLimitMps ||
      accessChanged ||
      road.lanes.length !== replacement.lanes.length ||
      road.lanes.some((idx, i) => {
        const a = before.lanes[idx]!;
        const b = after.lanes[replacement.lanes[i]!]!;
        return (
          lanes[idx] !== b.idx ||
          a.widthM !== b.widthM ||
          a.allowed.join() !== b.allowed.join() ||
          a.polyline.length !== b.polyline.length ||
          a.polyline.some(
            (point, j) => point.x !== b.polyline[j]!.x || point.y !== b.polyline[j]!.y,
          )
        );
      })
    )
      changedRoads.add(road.idx);
  }
  return {
    lanes,
    movements,
    roads,
    connectors,
    changedNodes,
    changedRoads,
    accessChangedRoads,
    /** Every part keeps its index (known only for `sameRoads`). */
    identity: false,
  };
}

export type PatchChanges = ReturnType<typeof patchChanges>;

/** TASK-489: whether `next` is `before` with other disruptions of the plan and nothing else: every
 * other part the same object, as the editor keeps them for such an edit (`editor/editor.ts`). */
/** TASK-523: whether `next` is `before` with its walk detail moved (`withWalkDetail`). */
export function walkDetailOnly(before: CompiledCity, next: CompiledCity): boolean {
  return (
    !!next.detail &&
    before.version === next.version &&
    before.lanes === next.lanes &&
    before.roads === next.roads &&
    before.walk !== next.walk
  );
}

export function disruptionsOnly(before: CompiledCity, next: CompiledCity): boolean {
  const same = <T extends object>(a: T, b: T, ...except: (keyof T)[]) => {
    const keys = Object.keys(b) as (keyof T)[];
    return (
      keys.length === Object.keys(a).length &&
      keys.every((key) => except.includes(key) || a[key] === b[key])
    );
  };
  return (
    !!before.transit &&
    !!next.transit &&
    same(before, next, 'version', 'transit') &&
    same(before.transit, next.transit, 'disruptions')
  );
}

export function remapRoute(route: Route, changes: PatchChanges): Route {
  // TASK-523: every index kept maps a route to the same indices (a route holds no -1 lane).
  if (changes.identity && route.targetLanes.every((lanes) => !lanes.includes(-1))) return route;
  return {
    ...route,
    roads: route.roads.map((i) => changes.roads[i] ?? -1),
    movements: route.movements.map((i) => changes.movements[i] ?? -1),
    targetLanes: route.targetLanes.map((lanes) =>
      lanes.map((i) => changes.lanes[i] ?? -1).filter((i) => i !== -1),
    ),
  };
}

// The index stores polyline segment ordinals, not lane indices.
export function createProjector(city: CompiledCity) {
  // TASK-523: made at the first projection (a patch that keeps the roads relocates no car).
  let segmentLanes: number[] | undefined;
  return (source: CLane | CMovement, positionM: number, vehicleClass: VehicleClass = 'car') => {
    const segments = (segmentLanes ??= city.lanes.flatMap((lane) =>
      lane.polyline.slice(1).map(() => lane.idx),
    ));
    const point = pointAtDistance(source.polyline, source.cumulative, positionM);
    const heading = headingAtDistance(source.polyline, source.cumulative, positionM);
    let best: { field: number; positionM: number; distance: number } | null = null;
    function consider(segment: CLane | CMovement, field: number) {
      for (let i = 1; i < segment.polyline.length; i++) {
        const a = segment.polyline[i - 1]!;
        const b = segment.polyline[i]!;
        const angle = Math.atan2(b.y - a.y, b.x - a.x) - heading;
        if (Math.cos(angle) < Math.cos(Math.PI / 6) - 1e-9) continue;
        const projection = project(point, a, b);
        if (projection.distance > 4 || (best && projection.distance >= best.distance - 1e-9))
          continue;
        best = {
          field,
          distance: projection.distance,
          positionM:
            segment.cumulative[i - 1]! +
            projection.fraction * (segment.cumulative[i]! - segment.cumulative[i - 1]!),
        };
      }
    }
    const lanes = [
      ...new Set(
        city.laneSpatial
          .search(point.x - 4, point.y - 4, point.x + 4, point.y + 4)
          .map((i) => segments[i])
          .filter((i): i is number => i !== undefined),
      ),
    ].sort((a, b) => a - b);
    for (const idx of lanes)
      if (city.lanes[idx]!.allowed.includes(vehicleClass)) consider(city.lanes[idx]!, idx);
    for (const movement of city.movements) {
      if (city.lanes[movement.toLane]!.allowed.includes(vehicleClass))
        consider(movement, -movement.idx - 1);
    }
    return best as { field: number; positionM: number; distance: number } | null;
  };
}

function project(p: Vec2, a: Vec2, b: Vec2) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  // A zero-length segment (a through node's movement after TASK-061) has no direction.
  if (dx === 0 && dy === 0) return { fraction: 0, distance: Math.hypot(p.x - a.x, p.y - a.y) };
  const fraction = Math.max(
    0,
    Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)),
  );
  return { fraction, distance: Math.hypot(p.x - a.x - fraction * dx, p.y - a.y - fraction * dy) };
}
