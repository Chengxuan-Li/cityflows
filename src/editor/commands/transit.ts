import { headingAtDistance, nearestOnPolyline, pointAtDistance } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { compile } from '../../network';
import { compileTransit, createWays } from '../../network/transit';
import type { CLane, CompiledCity } from '../../network/types';
import {
  allocateId,
  type City,
  type Command,
  type Depot,
  type DepotId,
  type Disruption,
  type Line,
  type LineId,
  type OperationsPlan,
  type Pattern,
  type PatternId,
  type Provenance,
  type Road,
  type RoadId,
  type TransitPatch,
  type TransitStopId,
  type TransitStopSpec,
  type UnusedStopReason,
  type VehicleType,
} from '../../schema';
import { applyPatch, diffTransit } from '../patch';
import { requireEntity, type CommandPatch } from './types';

// TASK-456: edits of the operations plan. Each handler edits a copy of the plan and returns the
// difference. What a person edits is authored from then on, so a second generation keeps it; what
// only follows an edit (a line whose stop is deleted, a stop on a split road) keeps its source.

type TransitCommand = Extract<
  Command,
  {
    kind:
      | 'addStop'
      | 'moveStop'
      | 'setStop'
      | 'deleteStop'
      | 'addLine'
      | 'setLine'
      | 'setPattern'
      | 'setService'
      | 'deleteLine'
      | 'setDepot'
      | 'deleteDepot'
      | 'setVehicleType'
      | 'setDisruption'
      | 'setTransit';
  }
>;

const noPlan: OperationsPlan = {
  stops: {},
  lines: {},
  vehicleTypes: {},
  depots: {},
  source: 'authored',
};

const authored = <T extends { provenance?: Provenance }>(element: T): T => ({
  ...element,
  provenance: { ...element.provenance, source: 'authored' },
});

/** `element` with these fields: null takes an optional one out, undefined leaves it. */
function withFields<T extends object>(element: T, fields: { [K in keyof T]?: T[K] | null }): T {
  const next = { ...element };
  for (const key of Object.keys(fields) as (keyof T)[]) {
    const value = fields[key];
    if (value === null) delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  return next;
}

/** Compiles what connectors, stops and the ways of buses need: no rail, airside or walk graph. */
export const compileWays = (city: City) =>
  compile({ ...city, rail: undefined, airport: undefined }, () => {});

const callsAt = (line: Line, stop: TransitStopId) =>
  line.patterns.some(({ stops }) => stops.some((call) => call.stop === stop));
const linesAt = (plan: OperationsPlan, stop: TransitStopId): LineId[] =>
  Object.values(plan.lines).flatMap((line) => (callsAt(line, stop) ? [line.id] : []));

function withoutDisruptions(plan: OperationsPlan, gone: (disruption: Disruption) => boolean) {
  const kept = plan.disruptions?.filter((disruption) => !gone(disruption));
  if (!kept || kept.length === plan.disruptions!.length) return plan;
  return withFields(plan, { disruptions: kept.length ? kept : null });
}

/** The plan without these stops: the lines that call there go on without them. */
function withoutStops(plan: OperationsPlan, gone: ReadonlySet<TransitStopId>): OperationsPlan {
  if (!gone.size) return plan;
  const lines = { ...plan.lines };
  for (const line of Object.values(lines))
    if ([...gone].some((stop) => callsAt(line, stop)))
      lines[line.id] = {
        ...line,
        patterns: line.patterns.map((pattern) => ({
          ...pattern,
          stops: pattern.stops.filter(({ stop }) => !gone.has(stop)),
        })),
      };
  const stops = Object.fromEntries(Object.entries(plan.stops).filter(([id]) => !gone.has(id)));
  return withoutDisruptions(
    { ...plan, stops, lines },
    (d) => d.kind === 'closeStop' && gone.has(d.stop),
  );
}

/** The plan without a depot: its lines have none. */
function withoutDepot(plan: OperationsPlan, id: DepotId): OperationsPlan {
  const depots = { ...plan.depots };
  delete depots[id];
  const lines = { ...plan.lines };
  for (const line of Object.values(lines))
    if (line.depot === id) lines[line.id] = withFields(line, { depot: null });
  return { ...plan, depots, lines };
}

/** Ways one after the other: each starts on the road the one before ends on. */
const joined = (parts: RoadId[][]) =>
  parts.reduce<RoadId[]>(
    (way, part) => [...way, ...(way.at(-1) === part[0] ? part.slice(1) : part)],
    [],
  );

/**
 * The bus lines' binding roads after an edit; `before` is the city compiled before it. A section
 * between two stops whose streets are still there keeps them under their names of now
 * (`replacements`: the roads a road has become); another gets the fastest way. Where there is no
 * way the binding goes: the line is off with the compile's warning and comes back when there is
 * one. Where a stop is off, its line is off too and the binding stays.
 *
 * A line that was off before has no sections: its roads are renamed, and if `touched` names it,
 * all its ways are looked up.
 */
function repairPaths(
  plan: OperationsPlan,
  before: CompiledCity,
  after: CompiledCity,
  replacements: Record<RoadId, RoadId[]>,
  touched?: ReadonlySet<LineId>,
): { plan: OperationsPlan; rerouted: [LineId, PatternId][] } {
  const ways = createWays(after);
  const old = before.transit;
  const rerouted: [LineId, PatternId][] = [];
  const become = (road: RoadId) => replacements[road] ?? [road];
  const renamed = (roads: RoadId[]) =>
    roads.some((id) => replacements[id]) ? joined(roads.map(become)) : roads;
  const names = (roads: number[], city: CompiledCity) => roads.map((idx) => city.roads[idx]!.id);
  const point = (id: TransitStopId) => {
    const at = plan.stops[id]?.at;
    if (at?.kind !== 'road') return null;
    const lane = after.index.lane.get(`${at.roadId}#${at.lane}`);
    if (lane === undefined || !ways.usable(lane)) return null;
    return { lane, positionM: at.positionM, road: at.roadId };
  };
  type Point = NonNullable<ReturnType<typeof point>>;

  /** An old way on the roads of now, or null where it is cut. */
  const kept = (roads: RoadId[], from: Point, to: Point): RoadId[] | null => {
    const parts = roads.map(become);
    const start = parts[0]!.indexOf(from.road);
    const end = parts.at(-1)!.lastIndexOf(to.road);
    if (start < 0 || end < 0) return null;
    parts.push(parts.pop()!.slice(0, end + 1));
    parts[0] = parts[0]!.slice(start);
    const way = joined(parts);
    if (way.length < 2) return way.length && to.positionM > from.positionM ? way : null;
    const idx = way.map((id) => after.index.road.get(id) ?? -1);
    return idx.every((road, i) => i === 0 || (idx[i - 1]! >= 0 && ways.next(idx[i - 1]!).has(road)))
      ? way
      : null;
  };

  const lines = { ...plan.lines };
  for (const line of Object.values(plan.lines)) {
    if (line.mode !== 'bus') continue;
    const maxMps = plan.vehicleTypes[line.vehicleType]?.maxSpeedMps ?? Infinity;
    const on = old?.lines[old.index.line.get(line.id) ?? -1]?.off.length === 0;
    const follow = !on && !touched?.has(line.id);

    const patterns = line.patterns.map((pattern, i): Pattern => {
      const own = on ? old!.patterns[old!.index.pattern.get(pattern.id) ?? -1] : undefined;
      let fresh = false;
      /** The way from stop to stop: 'off' where one of them is, null where there is none. */
      const way = (
        from: TransitStopId,
        to: TransitStopId,
        was: RoadId[] | null,
        round: boolean,
      ) => {
        const [a, b] = [point(from), point(to)];
        if (!a || !b) return 'off';
        const same = was && kept(was, a, b);
        if (same) return same;
        const leg = ways.route(a, b, maxMps, round);
        if (leg) fresh = true;
        return leg && names(leg.roads, after);
      };
      const settled = (roads: RoadId[], now: RoadId[] | 'off' | null) => {
        const next = now === 'off' ? renamed(roads) : now;
        return next?.length === roads.length && next.every((id, k) => id === roads[k])
          ? roads
          : next;
      };

      let next = pattern;
      const path = pattern.path?.kind === 'roads' ? pattern.path.roads : null;
      if (follow) {
        const roads = path && renamed(path);
        if (roads && roads !== path) next = { ...next, path: { kind: 'roads', roads } };
      } else if (pattern.stops.length > 1 && (path || own)) {
        const oldStops = own?.stops.map(({ stop }) => old!.stops[stop]!.id) ?? [];
        let at = -1;
        const match = pattern.stops.map(({ stop }) => (at = oldStops.indexOf(stop, at + 1)));
        const parts = pattern.stops.slice(1).map(({ stop }, k) => {
          const legs = own?.legs.slice(match[k]!, match[k + 1]!) ?? [];
          const was = legs.length ? joined(legs.map((leg) => names(leg.roads, before))) : null;
          return way(pattern.stops[k]!.stop, stop, was, false);
        });
        // A line that is off takes no other way.
        if (parts.some((part) => !Array.isArray(part))) fresh = false;
        if (path) {
          const found = parts.filter((part) => Array.isArray(part));
          const all = parts.includes('off')
            ? 'off'
            : found.length === parts.length
              ? joined(found)
              : null;
          const roads = settled(path, all);
          if (roads !== path)
            next = withFields(next, { path: roads && { kind: 'roads' as const, roads } });
        }
      }
      if (pattern.turn?.kind === 'loop' && pattern.turn.roads) {
        const { roads } = pattern.turn;
        const last = pattern.stops.at(-1)?.stop;
        const first = line.patterns[(i + 1) % line.patterns.length]!.stops[0]?.stop;
        const leg = own?.turn?.kind === 'loop' ? own.turn.legs[0] : undefined;
        const round =
          follow || !last || !first
            ? renamed(roads)
            : settled(roads, way(last, first, leg ? names(leg.roads, before) : null, true));
        if (round !== roads)
          next = { ...next, turn: { kind: 'loop', ...(round ? { roads: round } : {}) } };
      }
      if (fresh) rerouted.push([line.id, pattern.id]);
      return next;
    });
    if (patterns.some((pattern, i) => pattern !== line.patterns[i]))
      lines[line.id] = { ...line, patterns };
  }
  return { plan: { ...plan, lines }, rerouted };
}

/** After an edit of a stop: the binding roads of its lines, where they no longer lead along their
 * stops. */
function repairLines(city: City, plan: OperationsPlan, touched: LineId[]): OperationsPlan {
  const binds = ({ path, turn }: Pattern) =>
    path?.kind === 'roads' || (turn?.kind === 'loop' && turn.roads !== undefined);
  if (!touched.some((id) => plan.lines[id]!.patterns.some(binds))) return plan;
  const result = compileWays(city);
  if (!result.ok) return plan;
  const { compiled } = result;
  const transit = compileTransit(city, plan, compiled, []);
  const broken = touched.filter((id) =>
    transit?.lines[transit.index.line.get(id)!]!.off.some(
      (code) => code === 'transit_path_broken' || code === 'transit_missing_ref',
    ),
  );
  if (!broken.length) return plan;
  const repaired = repairPaths(plan, compiled, compiled, {}, new Set(broken)).plan;
  const lines = { ...plan.lines };
  for (const id of broken) lines[id] = repaired.lines[id]!;
  return { ...plan, lines };
}

/** The outermost lane on the kerb side a bus may use: the kerb is right of travel, and left of it
 * in left-hand traffic, where lane 0 is the outermost. Without one, the outermost lane. */
function kerbLane(road: Road, drivingSide: City['drivingSide']): number {
  const inward = road.lanes.map((_, lane) =>
    drivingSide === 'right' ? road.lanes.length - 1 - lane : lane,
  );
  return inward.find((lane) => road.lanes[lane]!.allowed.includes('bus')) ?? inward[0]!;
}

/** The lane on `road` of what stood in lane `lane` of `was`: at the kerb it stays at the kerb, and
 * elsewhere in its lane while that takes buses. */
function laneOn(road: Road, was: Road, lane: number, drivingSide: City['drivingSide']): number {
  return lane !== kerbLane(was, drivingSide) && road.lanes[lane]?.allowed.includes('bus')
    ? lane
    : kerbLane(road, drivingSide);
}

interface RoadPoint {
  roadId: RoadId;
  lane: number;
  positionM: number;
}
const samePlace = (a: RoadPoint, b: RoadPoint) =>
  a.roadId === b.roadId && a.lane === b.lane && Math.abs(a.positionM - b.positionM) < 1e-8;

/**
 * TASK-456: the operations plan along with a road edit (`patch`), whose cities before and after it
 * are compiled. `replacements`: the roads a road has become.
 *
 * - A stop stays where it stood, on the road that is there now, at the kerb if it was at the kerb.
 * - A stop whose road runs the other way, or is inside a junction now, is off: `unused`.
 * - A stop or depot whose road is gone goes; its lines go on without it.
 * - The binding roads of bus lines follow (`repairPaths`).
 */
export function carryPlan(
  city: City,
  patch: CommandPatch,
  before: CompiledCity,
  after: CompiledCity,
  replacements: Record<RoadId, RoadId[]> = {},
): CommandPatch {
  if (!city.transit || !before.transit) return patch;
  const draft = applyPatch(city, patch);
  const { drivingSide } = draft;
  const inner = (c: City) => Object.values(c.junctionGroups ?? {}).flatMap((g) => g.innerRoads);
  const wasInner = new Set(inner(city));
  const nowInner = new Set(inner(draft).filter((id) => !wasInner.has(id)));
  const warn = (code: string, refs: string[], message: string) =>
    (patch.warnings ??= []).push({ severity: 'warning', code, refs, message });
  const laneOf = (compiled: CompiledCity, { roadId, lane }: { roadId: RoadId; lane: number }) =>
    compiled.lanes[compiled.index.lane.get(`${roadId}#${lane}`) ?? -1];
  const reversed = (id: RoadId) => {
    const [was, now] = [city.roads[id]!, draft.roads[id]!];
    return now.from === was.to && now.to === was.from && now.from !== now.to;
  };
  const standing = (lane: CLane, positionM: number): Vec2 =>
    pointAtDistance(lane.polyline, lane.cumulative, positionM);

  /** Where a point on a lane is now, and how far that is; null where its road is gone. */
  const moved = (at: RoadPoint): { at: RoadPoint; byM: number } | null => {
    const lane = laneOf(before, at);
    const was = city.roads[at.roadId];
    if (!lane || !was) return { at, byM: 0 }; // it was nowhere before
    const here = standing(lane, at.positionM);
    const heading = headingAtDistance(lane.polyline, lane.cumulative, at.positionM);
    let best: { at: RoadPoint; byM: number } | null = null;
    for (const roadId of replacements[at.roadId] ?? [at.roadId]) {
      const road = draft.roads[roadId];
      if (!road?.lanes.length) continue;
      const to = { roadId, lane: laneOn(road, was, at.lane, drivingSide) };
      const target = laneOf(after, to);
      if (!target) continue;
      if (
        roadId === at.roadId &&
        to.lane === at.lane &&
        target.polyline.length === lane.polyline.length &&
        target.polyline.every((p, i) => p.x === lane.polyline[i]!.x && p.y === lane.polyline[i]!.y)
      )
        return at.positionM > target.stopM && at.positionM <= lane.stopM
          ? { at: { ...at, positionM: target.stopM }, byM: at.positionM - target.stopM }
          : { at, byM: 0 };
      const near = nearestOnPolyline(target.polyline, here);
      const along = near.direction.x * Math.cos(heading) + near.direction.y * Math.sin(heading);
      if (roadId !== at.roadId && along < 0) continue;
      const positionM = Math.min(near.along, target.stopM);
      const found = standing(target, positionM);
      const byM = Math.hypot(found.x - here.x, found.y - here.y);
      if (!best || byM < best.byM) best = { at: { ...to, positionM }, byM };
    }
    return best;
  };

  let plan = city.transit;
  const gone = new Set<TransitStopId>();
  const stops = { ...plan.stops };
  for (const stop of Object.values(plan.stops)) {
    const { at } = stop;
    if (at.kind !== 'road') continue;
    const lines = linesAt(plan, stop.id);
    const off = (reason: UnusedStopReason, why: string) => {
      const lane = laneOf(before, at);
      if (!lane) return;
      stops[stop.id] = {
        ...stop,
        at: { kind: 'unused', pos: standing(lane, at.positionM), reason },
      };
      warn(
        'transit_stop_off',
        [stop.id, at.roadId, ...lines],
        `Stop ${stop.id} is off: ${at.roadId} ${why}`,
      );
    };
    if (city.roads[at.roadId] && draft.roads[at.roadId] && reversed(at.roadId)) {
      off('wrong_side', 'runs the other way');
      continue;
    }
    const next = moved(at);
    if (!next) {
      gone.add(stop.id);
      warn(
        'transit_stop_removed',
        [stop.id, at.roadId, ...lines],
        `Removed stop ${stop.id} with road ${at.roadId}`,
      );
    } else if (nowInner.has(next.at.roadId)) off('junction_group', 'is inside a junction');
    else if (!samePlace(at, next.at)) {
      stops[stop.id] = { ...stop, at: { kind: 'road', ...next.at } };
      if (next.byM > 0.01)
        warn(
          'transit_stop_moved',
          [stop.id, next.at.roadId, ...lines],
          `Moved stop ${stop.id} to lane ${next.at.lane} of ${next.at.roadId}`,
        );
    }
  }
  plan = withoutStops({ ...plan, stops }, gone);

  for (const depot of Object.values(plan.depots)) {
    if ('placeId' in depot.at) continue;
    const next = moved(depot.at);
    if (!next) {
      plan = withoutDepot(plan, depot.id);
      warn(
        'transit_depot_removed',
        [depot.id, depot.at.roadId],
        `Removed depot ${depot.id} with road ${depot.at.roadId}`,
      );
    } else if (!samePlace(depot.at, next.at))
      plan = { ...plan, depots: { ...plan.depots, [depot.id]: { ...depot, at: next.at } } };
  }

  const repaired = repairPaths(plan, before, after, replacements);
  for (const [line, pattern] of repaired.rerouted)
    warn(
      'transit_path_rerouted',
      [line, pattern],
      `Line ${line} takes another way: its streets have changed`,
    );
  const transit = diffTransit(city.transit, repaired.plan);
  if (transit !== undefined) patch.transit = transit;
  return patch;
}

/**
 * Whether an edit of roads or junction groups can change the plan: whether a road it sets or takes
 * away, an inner road of a group it sets or takes away, or a road at a node of such a group carries
 * a stop, a depot or a binding road of a line. A line bound by no roads keeps its compiled way
 * without a warning that it changed.
 */
function reachesPlan(city: City, plan: OperationsPlan, patch: CommandPatch): boolean {
  const roads = new Set([...Object.keys(patch.set.roads ?? {}), ...(patch.remove.roads ?? [])]);
  const nodes = new Set<string>();
  const groups = [
    ...Object.values(patch.set.junctionGroups ?? {}),
    ...(patch.remove.junctionGroups ?? []).map((id) => city.junctionGroups![id]!),
  ];
  for (const group of groups) {
    for (const id of group.innerRoads) roads.add(id);
    for (const id of group.nodes) nodes.add(id);
  }
  const reached = (id: RoadId) => {
    if (roads.has(id)) return true;
    const road = city.roads[id];
    return road !== undefined && (nodes.has(road.from) || nodes.has(road.to));
  };
  return (
    Object.values(plan.stops).some(({ at }) => at.kind === 'road' && reached(at.roadId)) ||
    Object.values(plan.depots).some(({ at }) => 'roadId' in at && reached(at.roadId)) ||
    Object.values(plan.lines).some(({ patterns }) =>
      patterns.some(
        ({ path, turn }) =>
          (path?.kind === 'roads' && path.roads.some(reached)) ||
          (turn?.kind === 'loop' && turn.roads?.some(reached)),
      ),
    )
  );
}

/** TASK-480: the plan along with a deleted place: its depots go, and their lines have none. */
export function withoutPlace(city: City, placeId: string, patch: CommandPatch): CommandPatch {
  if (!city.transit) return patch;
  let plan = city.transit;
  for (const { id, at } of Object.values(plan.depots)) {
    if (!('placeId' in at) || at.placeId !== placeId) continue;
    plan = withoutDepot(plan, id);
    (patch.warnings ??= []).push({
      severity: 'warning',
      code: 'transit_depot_removed',
      refs: [id, placeId],
      message: `Removed depot ${id} with place ${placeId}`,
    });
  }
  const transit = diffTransit(city.transit, plan);
  if (transit !== undefined) patch.transit = transit;
  return patch;
}

/** `carryPlan` for an edit that has not compiled its cities. */
export function withPlan(city: City, patch: CommandPatch): CommandPatch {
  if (!city.transit || !reachesPlan(city, city.transit, patch)) return patch;
  const before = compileWays(city);
  const after = compileWays(applyPatch(city, patch));
  // The editor reports structural errors at commit.
  return before.ok && after.ok ? carryPlan(city, patch, before.compiled, after.compiled) : patch;
}

function checkRoadPoint(city: City, at: { roadId: RoadId; lane: number }) {
  if (!requireEntity(city.roads, at.roadId).lanes[at.lane])
    throw new Error(`Road ${at.roadId} has no lane ${at.lane}`);
}

function checkStop(city: City, at: TransitStopSpec['at']) {
  if (at.kind === 'road') checkRoadPoint(city, at);
  else if (at.kind === 'tramStop') requireEntity(city.rail?.tramStops ?? {}, at.id);
  else if (at.kind === 'platform') requireEntity(city.rail?.platforms ?? {}, at.id);
}

function checkPattern(city: City, plan: OperationsPlan, pattern: Omit<Pattern, 'id'>) {
  const { stops, path, turn } = pattern;
  for (const { stop } of stops) requireEntity(plan.stops, stop);
  if (path?.kind === 'roads') for (const id of path.roads) requireEntity(city.roads, id);
  if (turn?.kind === 'loop') for (const id of turn.roads ?? []) requireEntity(city.roads, id);
  if (turn?.kind === 'gateway')
    for (const id of [turn.out, turn.in]) requireEntity(city.places, id);
}

function checkLine(plan: OperationsPlan, line: Partial<Pick<Line, 'vehicleType' | 'depot'>>) {
  if (line.vehicleType !== undefined) requireEntity(plan.vehicleTypes, line.vehicleType);
  if (line.depot !== undefined) requireEntity(plan.depots, line.depot);
}

function patternOf(line: Line, id: PatternId): Pattern {
  const pattern = line.patterns.find((p) => p.id === id);
  if (!pattern) throw new Error(`Unknown entity: ${id}`);
  return pattern;
}

/** The plan with a generator's patch, which may touch only what is generated and must be made of
 * the city as it is: the ids it adds are the next ones. */
function withGenerated(city: City, plan: OperationsPlan, transit: TransitPatch, nextId: number) {
  if (nextId < city.nextId) throw new Error(`The next id is ${city.nextId}, not ${nextId}`);
  for (const key of ['stops', 'lines', 'vehicleTypes', 'depots'] as const) {
    const set: Record<string, { provenance?: Provenance }> = transit.set[key] ?? {};
    const before: Record<string, { provenance?: Provenance }> = plan[key];
    for (const id of transit.remove[key] ?? []) requireEntity(before, id);
    for (const id of [...Object.keys(set), ...(transit.remove[key] ?? [])]) {
      const number = Number(id.slice(id.indexOf(':') + 1));
      if (before[id] ? before[id].provenance?.source !== 'generated' : number < city.nextId)
        throw new Error(`${id} is not generated`);
      if (number >= nextId) throw new Error(`${id} is not below the next id ${nextId}`);
    }
  }
  const next = applyPatch({ ...city, transit: plan }, { set: {}, remove: {}, transit }).transit!;
  for (const stop of Object.values(transit.set.stops ?? {})) checkStop(city, stop.at);
  for (const line of Object.values(transit.set.lines ?? {})) {
    checkLine(next, line);
    for (const pattern of line.patterns) checkPattern(city, next, pattern);
  }
  return next;
}

export function editTransit(city: City, command: TransitCommand): CommandPatch {
  const plan = city.transit ?? noPlan;
  const counter = { nextId: city.nextId };
  const commit = (next: OperationsPlan): CommandPatch => {
    const transit = diffTransit(city.transit, next);
    return {
      set: {},
      remove: {},
      ...(transit === undefined ? {} : { transit }),
      ...(counter.nextId === city.nextId ? {} : { nextId: counter.nextId }),
    };
  };
  const withStop = (stop: TransitStopSpec): OperationsPlan => ({
    ...plan,
    stops: { ...plan.stops, [stop.id]: authored(stop) },
  });
  const setLine = (line: Line) =>
    commit({ ...plan, lines: { ...plan.lines, [line.id]: authored(line) } });

  switch (command.kind) {
    case 'addStop':
      checkStop(city, command.stop.at);
      return commit(withStop({ ...command.stop, id: allocateId(counter, 'sp') }));
    case 'moveStop': {
      checkStop(city, command.at);
      const stop = requireEntity(plan.stops, command.stopId);
      const next = withStop({ ...stop, at: command.at });
      return commit(repairLines(city, next, linesAt(plan, stop.id)));
    }
    case 'setStop': {
      const { name, bay, capacity, places, shelter } = command;
      const stop = requireEntity(plan.stops, command.stopId);
      return commit(withStop(withFields(stop, { name, bay, capacity, places, shelter })));
    }
    case 'deleteStop': {
      const { id } = requireEntity(plan.stops, command.stopId);
      return commit(repairLines(city, withoutStops(plan, new Set([id])), linesAt(plan, id)));
    }
    case 'addLine': {
      const { patterns, ...given } = command.line;
      checkLine(plan, given);
      for (const pattern of patterns) checkPattern(city, plan, pattern);
      const id = allocateId(counter, 'ln');
      return setLine({
        ...given,
        id,
        patterns: patterns.map((pattern) => ({ ...pattern, id: allocateId(counter, 'pt') })),
      });
    }
    case 'setLine': {
      const { name, mode, color, vehicleType, depot } = command;
      const line = requireEntity(plan.lines, command.lineId);
      checkLine(plan, { vehicleType, depot: depot ?? undefined });
      return setLine(withFields(line, { name, mode, color, vehicleType, depot }));
    }
    case 'setPattern': {
      const { patternId, pattern } = command;
      const line = requireEntity(plan.lines, command.lineId);
      if (pattern) checkPattern(city, plan, pattern);
      if (patternId === undefined) {
        if (!pattern) throw new Error('No pattern to remove');
        const added = { ...pattern, id: allocateId(counter, 'pt') };
        return setLine({ ...line, patterns: [...line.patterns, added] });
      }
      const at = line.patterns.indexOf(patternOf(line, patternId));
      const next = pattern ? [{ ...pattern, id: patternId }] : [];
      return setLine({ ...line, patterns: line.patterns.toSpliced(at, 1, ...next) });
    }
    case 'setService': {
      const line = requireEntity(plan.lines, command.lineId);
      const pattern = patternOf(line, command.patternId);
      const next = { ...pattern, service: command.service };
      return setLine({
        ...line,
        patterns: line.patterns.map((p) => (p === pattern ? next : p)),
      });
    }
    case 'deleteLine': {
      const { id } = requireEntity(plan.lines, command.lineId);
      const lines = { ...plan.lines };
      delete lines[id];
      return commit(withoutDisruptions({ ...plan, lines }, (d) => 'line' in d && d.line === id));
    }
    case 'setDepot': {
      const { at } = command.depot;
      if ('placeId' in at) requireEntity(city.places, at.placeId);
      else checkRoadPoint(city, at);
      const { depotId } = command;
      const before = depotId === undefined ? undefined : requireEntity(plan.depots, depotId);
      const id = depotId ?? allocateId(counter, 'dp');
      const depot: Depot = { ...command.depot, id, provenance: before?.provenance };
      return commit({ ...plan, depots: { ...plan.depots, [id]: authored(depot) } });
    }
    case 'deleteDepot':
      return commit(withoutDepot(plan, requireEntity(plan.depots, command.depotId).id));
    case 'setVehicleType': {
      const { vehicleTypeId } = command;
      const before =
        vehicleTypeId === undefined ? undefined : requireEntity(plan.vehicleTypes, vehicleTypeId);
      const id = vehicleTypeId ?? allocateId(counter, 'vt');
      const type: VehicleType = { ...command.vehicleType, id, provenance: before?.provenance };
      return commit({ ...plan, vehicleTypes: { ...plan.vehicleTypes, [id]: authored(type) } });
    }
    case 'setTransit':
      counter.nextId = command.nextId;
      return commit(withGenerated(city, plan, command.transit, command.nextId));
    case 'setDisruption': {
      const { index, disruption } = command;
      const all = plan.disruptions ?? [];
      if (index !== undefined && !all[index]) throw new Error(`No disruption ${index}`);
      if (disruption?.kind === 'closeStop') requireEntity(plan.stops, disruption.stop);
      else if (disruption?.kind === 'blockTrack')
        requireEntity(city.rail?.tracks ?? {}, disruption.track);
      else if (disruption) requireEntity(plan.lines, disruption.line);
      const next = all.toSpliced(
        index ?? all.length,
        index === undefined ? 0 : 1,
        ...(disruption ? [disruption] : []),
      );
      return commit(withFields(plan, { disruptions: next.length ? next : null }));
    }
  }
}
