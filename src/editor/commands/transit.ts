import { compile } from '../../network';
import { compileTransit, createWays } from '../../network/transit';
import type { CompiledCity } from '../../network/types';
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
  type RoadId,
  type TransitStopId,
  type TransitStopSpec,
  type VehicleType,
} from '../../schema';
import { diffTransit } from '../patch';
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
      | 'setDisruption';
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

/** Compiles what stops and the ways of buses need: no rail, airside or walk graph. */
const compileWays = (city: City) =>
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
