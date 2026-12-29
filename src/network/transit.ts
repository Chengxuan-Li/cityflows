import { MinHeap } from '../geo/heap';
import { headingAtDistance, pointAtDistance } from '../geo/polyline';
import {
  isEmptyPlan,
  SERVICE_DAY_S,
  vehicleClasses,
  type City,
  type Depot,
  type Disruption,
  type Line,
  type MarkingThemeId,
  type OperationsPlan,
  type Pattern,
  type Service,
  type TransitStopSpec,
} from '../schema';
import { geographicMarkingTheme } from '../schema/marking-theme';
import { isLaneDrop } from './lane-drop';
import { namesTracks, railLine } from './rail-lines';
import type {
  CLeg,
  CompiledCity,
  CPattern,
  CTransit,
  CTransitStop,
  Diagnostic,
  TransitProblem,
} from './types';
import { zoneReach } from './zones';

// TASK-450: the operations plan on the compiled city. A line that cannot be served is off, with a
// warning for every reason; nothing here fails the compile.

const busClass = vehicleClasses.indexOf('bus');
/** Length of a lay-by for one bus, where the plan names no capacity. */
const LAYBY_PLACE_M = 15;
/** Whether drivers let a bus out of its bay (TASK-452 phase 5), by the country the city lies in,
 * whatever markings it is drawn with. Germany: StVO 20(5), a duty, and Switzerland's is like it; the
 * region holds both. United Kingdom: a courtesy the Highway Code asks for. United States: no general
 * rule; some states have one, not those of the bundled cities. */
const lettingOut: Record<MarkingThemeId, boolean> = { de: true, uk: true, us: false };

const sorted = <T extends { id: string }>(record: Record<string, T>): T[] =>
  Object.keys(record)
    .sort()
    .map((id) => record[id]!);
const indexOf = (entities: { id: string; idx: number }[]) =>
  new Map(entities.map((entity) => [entity.id, entity.idx]));

type Problem = [code: TransitProblem, message: string, refs: string[]];
type Report = (...problem: Problem) => void;
interface Point {
  lane: number;
  positionM: number;
}

/** Ways of a bus over the compiled roads, for the stations of a plan. */
export function createWays(compiled: CompiledCity) {
  const { roads, lanes, movements } = compiled;
  const usable = (lane: number) =>
    lanes[lane]!.allowed.includes('bus') && roads[lanes[lane]!.road]!.access[busClass] !== 'no';
  const cache = new Map<number, Map<number, number>>();
  /** Per road a bus can go on to, the movement; a U-turn only where there is no other. */
  const next = (road: number) => {
    let edges = cache.get(road);
    if (edges) return edges;
    edges = new Map();
    for (const lane of roads[road]!.lanes) {
      if (!usable(lane)) continue;
      for (const idx of lanes[lane]!.out) {
        const movement = movements[idx]!;
        if (movement.neverGreen || !usable(movement.toLane) || isLaneDrop(compiled, movement))
          continue;
        const to = lanes[movement.toLane]!.road;
        const known = edges.get(to);
        if (
          known === undefined ||
          (movements[known]!.turn === 'uturn' && movement.turn !== 'uturn')
        )
          edges.set(to, idx);
      }
    }
    cache.set(road, edges);
    return edges;
  };
  const measure = (way: number[], from: Point, to: Point, maxMps: number): CLeg => {
    const speed = (road: number) => Math.min(maxMps, roads[road]!.speedLimitMps);
    if (way.length === 1) {
      const lengthM = to.positionM - from.positionM;
      return { roads: way, lengthM, driveS: lengthM / speed(way[0]!) };
    }
    let lengthM = Math.max(0, lanes[from.lane]!.lengthM - from.positionM);
    let driveS = lengthM / speed(way[0]!);
    for (let i = 1; i < way.length; i++) {
      const movement = movements[next(way[i - 1]!).get(way[i]!)!]!;
      const along =
        movement.lengthM + (i === way.length - 1 ? to.positionM : lanes[movement.toLane]!.lengthM);
      lengthM += along;
      driveS += along / speed(way[i]!);
    }
    return { roads: way, lengthM, driveS };
  };
  /** The fastest way by free flow, or null. Roads for access only are used where a car to or
   * from their zone may use them. `round`: a bus may turn round in the street. */
  const route = (from: Point, to: Point, maxMps: number, round: boolean): CLeg | null => {
    if (!usable(from.lane) || !usable(to.lane)) return null;
    const start = lanes[from.lane]!.road;
    const goal = lanes[to.lane]!.road;
    if (start === goal && to.positionM > from.positionM) return measure([start], from, to, maxMps);
    const reach = zoneReach(compiled, busClass);
    const near = new Set(
      [start, goal].flatMap((road) => reach[roads[road]!.zone[busClass]!] ?? []),
    );
    const open = (road: number) =>
      road === goal ||
      roads[road]!.access[busClass] === 'yes' ||
      near.has(roads[road]!.zone[busClass]!);
    const costS = new Map<number, number>();
    const before = new Map<number, number>();
    const heap = new MinHeap();
    const relax = (road: number, atS: number) => {
      for (const [to, idx] of next(road)) {
        if ((movements[idx]!.turn === 'uturn' && !round) || !open(to)) continue;
        const speed = Math.min(maxMps, roads[to]!.speedLimitMps);
        const s = atS + (movements[idx]!.lengthM + roads[to]!.lengthM) / speed;
        if (s >= (costS.get(to) ?? Infinity)) continue;
        costS.set(to, s);
        before.set(to, road);
        heap.push(to, s);
      }
    };
    relax(start, 0);
    for (let road = heap.pop(); road !== undefined; road = heap.pop()) {
      if (heap.cost > costS.get(road)!) continue;
      if (road === goal) {
        const way = [goal];
        do way.unshift(before.get(way[0]!)!);
        while (way[0] !== start);
        return measure(way, from, to, maxMps);
      }
      if (road !== start) relax(road, heap.cost);
    }
    return null;
  };
  return { usable, next, measure, route };
}
type Ways = ReturnType<typeof createWays>;

function compileStop(
  spec: TransitStopSpec,
  idx: number,
  city: City,
  compiled: CompiledCity,
  ways: Ways,
): { stop: CTransitStop; problem?: Problem } {
  const { at, bay } = spec;
  const stop: CTransitStop = {
    idx,
    id: spec.id,
    name: spec.name,
    kind: at.kind,
    lane: -1,
    positionM: 0,
    capacity: spec.capacity ?? 1,
    bay: bay.kind,
    bayCapacity:
      bay.kind === 'layby'
        ? (bay.capacity ?? Math.max(1, Math.floor(bay.lengthM / LAYBY_PLACE_M)))
        : 0,
    letOut: lettingOut[geographicMarkingTheme(city.geo)] && spec.letOut !== false,
    places: (spec.places ?? []).flatMap((id) => compiled.index.place.get(id) ?? []),
  };
  if (at.kind === 'unused') return { stop };
  if (at.kind !== 'road') {
    stop.ref = at.id;
    const known = at.kind === 'tramStop' ? city.rail?.tramStops : city.rail?.platforms;
    return known?.[at.id]
      ? { stop }
      : {
          stop,
          problem: [
            'transit_missing_ref',
            `Stop ${spec.id} names ${at.id}, which is gone`,
            [at.id],
          ],
        };
  }
  const road = compiled.roads[compiled.index.road.get(at.roadId) ?? -1];
  if (!road)
    return {
      stop,
      problem: [
        'transit_missing_ref',
        `Stop ${spec.id} names road ${at.roadId}, which is gone`,
        [at.roadId],
      ],
    };
  const lane = compiled.lanes[road.lanes[at.lane] ?? -1];
  if (!lane || !ways.usable(lane.idx))
    return {
      stop,
      problem: [
        'transit_no_bus_lane',
        `Stop ${spec.id} is on lane ${at.lane} of ${at.roadId}, which buses may not use`,
        [at.roadId],
      ],
    };
  if (road.group !== undefined)
    return {
      stop,
      problem: [
        'transit_stop_inner_road',
        `Stop ${spec.id} is on ${at.roadId}, inside a junction`,
        [at.roadId],
      ],
    };
  if (!(at.positionM >= 0 && at.positionM <= lane.lengthM))
    return {
      stop,
      problem: [
        'transit_stop_off_lane',
        `Stop ${spec.id} at ${at.positionM} m is off lane ${lane.id}`,
        [at.roadId],
      ],
    };
  // TASK-471 leftover: a stop past its lane's line, which moved after the stop was placed, stands
  // at the line, where an edit that moves the line carries it (`carryPlan`).
  const positionM = Math.min(at.positionM, lane.stopM);
  const pos = pointAtDistance(lane.polyline, lane.cumulative, positionM);
  const heading = headingAtDistance(lane.polyline, lane.cumulative, positionM);
  const side = (compiled.drivingSide === 'right' ? lane.widthM : -lane.widthM) / 2;
  stop.lane = lane.idx;
  stop.positionM = positionM;
  stop.pos = pos;
  stop.heading = heading;
  stop.kerb = { x: pos.x - Math.sin(heading) * side, y: pos.y + Math.cos(heading) * side };
  return { stop };
}

function serviceProblem(service: Service): string | null {
  const within = (s: number) => s >= 0 && s <= SERVICE_DAY_S;
  if (service.kind === 'trips')
    return service.departS.every((s, i) => within(s) && (i === 0 || s > service.departS[i - 1]!))
      ? null
      : 'a departure outside the service day (0 to 30 h) or out of order';
  return service.windows.every(
    ({ fromS, toS, headwayS }, i) =>
      within(fromS) &&
      within(toS) &&
      toS > fromS &&
      headwayS > 0 &&
      (i === 0 || fromS >= service.windows[i - 1]!.toS),
  )
    ? null
    : 'a window outside the service day (0 to 30 h) or out of order';
}

/** A bus pattern's legs over its binding path, in order; null where the path does not connect. */
function pathLegs(
  roads: number[],
  points: Point[],
  compiled: CompiledCity,
  ways: Ways,
  maxMps: number,
): CLeg[] | null {
  if (roads.some((road, i) => i > 0 && !ways.next(roads[i - 1]!).has(road))) return null;
  const roadOf = ({ lane }: Point) => compiled.lanes[lane]!.road;
  if (roads[0] !== roadOf(points[0]!)) return null;
  const legs: CLeg[] = [];
  let at = 0;
  for (let i = 1; i < points.length; i++) {
    const [from, to] = [points[i - 1]!, points[i]!];
    const onward = (j: number) =>
      roads[j] === roadOf(to) && (j > at || to.positionM > from.positionM);
    let j = i === points.length - 1 ? roads.length - 1 : at;
    while (j < roads.length && !onward(j)) j++;
    if (j >= roads.length) return null;
    legs.push(ways.measure(roads.slice(at, j + 1), from, to, maxMps));
    at = j;
  }
  return legs;
}

export function compileTransit(
  city: City,
  plan: OperationsPlan,
  compiled: CompiledCity,
  diagnostics: Diagnostic[],
): CTransit | undefined {
  if (isEmptyPlan(plan)) return undefined;
  const ways = createWays(compiled);
  const warn = ([code, message, refs]: Problem) => {
    diagnostics.push({ severity: 'warning', code, refs, message });
  };

  const lineSpecs = sorted(plan.lines);
  const callers = new Map<string, Set<string>>();
  for (const line of lineSpecs)
    for (const { stops } of line.patterns)
      for (const { stop } of stops) {
        if (!callers.has(stop)) callers.set(stop, new Set());
        callers.get(stop)!.add(line.id);
      }
  const stops: CTransitStop[] = [];
  const badStops = new Map<string, TransitProblem>();
  for (const spec of sorted(plan.stops)) {
    const { stop, problem } = compileStop(spec, stops.length, city, compiled, ways);
    stops.push(stop);
    if (problem) {
      const [code, message, refs] = problem;
      badStops.set(spec.id, code);
      warn([code, message, [spec.id, ...refs, ...(callers.get(spec.id) ?? [])]]);
    }
    for (const id of spec.places ?? [])
      if (!compiled.index.place.has(id))
        warn([
          'transit_missing_ref',
          `Stop ${spec.id} serves place ${id}, which is gone`,
          [spec.id, id],
        ]);
  }
  const vehicleTypes = sorted(plan.vehicleTypes).map((type, idx) => ({ ...type, idx }));
  const depotSpecs = sorted(plan.depots);
  const index = {
    stop: indexOf(stops),
    line: new Map<string, number>(),
    pattern: new Map<string, number>(),
    vehicleType: indexOf(vehicleTypes),
    depot: new Map(depotSpecs.map(({ id }, idx) => [id, idx])),
  };

  /** Where vehicles leave a depot and come back to it, or the id it misses. */
  const depotPoints = ({ at }: Depot): { out: Point[]; in: Point[] } | string => {
    if ('placeId' in at) {
      const place = compiled.places[compiled.index.place.get(at.placeId) ?? -1];
      if (!place) return at.placeId;
      const points = (connectors: number[]) =>
        connectors.map((idx) => compiled.connectors[idx]!).filter((c) => ways.usable(c.lane));
      return { out: points(place.connectorsOut), in: points(place.connectorsIn) };
    }
    const road = compiled.roads[compiled.index.road.get(at.roadId) ?? -1];
    if (!road) return at.roadId;
    const lane = compiled.lanes[road.lanes[at.lane] ?? -1];
    const here =
      lane && at.positionM >= 0 && at.positionM <= lane.lengthM
        ? [{ lane: lane.idx, positionM: Math.min(at.positionM, lane.stopM) }]
        : [];
    return { out: here, in: here };
  };
  const depots = depotSpecs.map((spec, idx) => ({
    idx,
    id: spec.id,
    points: depotPoints(spec),
    capacity: spec.capacity,
  }));

  const lines: CTransit['lines'] = [];
  const patterns: CPattern[] = [];
  for (const spec of lineSpecs) {
    const line: CTransit['lines'][number] = {
      idx: lines.length,
      id: spec.id,
      name: spec.name,
      mode: spec.mode,
      ...(spec.color === undefined ? {} : { color: spec.color }),
      vehicleType: index.vehicleType.get(spec.vehicleType) ?? -1,
      depot: spec.depot === undefined ? -1 : (index.depot.get(spec.depot) ?? -1),
      patterns: [],
      off: [],
    };
    lines.push(line);
    index.line.set(line.id, line.idx);
    const off = (code: TransitProblem) => {
      if (!line.off.includes(code)) line.off.push(code);
    };
    const bad: Report = (code, message, refs) => {
      off(code);
      warn([code, `Line ${spec.id} is off: ${message}`, [spec.id, ...refs]]);
    };

    const type = vehicleTypes[line.vehicleType];
    if (!type)
      bad('transit_missing_ref', `its vehicle type ${spec.vehicleType} is gone`, [
        spec.vehicleType,
      ]);
    const depot = depots[line.depot];
    if (spec.depot !== undefined && !depot)
      bad('transit_missing_ref', `its depot ${spec.depot} is gone`, [spec.depot]);
    else if (typeof depot?.points === 'string')
      bad('transit_missing_ref', `its depot ${depot.id} is at ${depot.points}, which is gone`, [
        depot.id,
        depot.points,
      ]);
    if (!spec.patterns.length) bad('transit_few_stops', 'it has no pattern', []);

    for (const pattern of spec.patterns) {
      for (const [problem, message] of patternProblems(pattern))
        bad(problem, `${pattern.id} has ${message}`, [pattern.id]);
      for (const id of new Set(pattern.stops.map(({ stop }) => stop))) {
        const stop = stops[index.stop.get(id) ?? -1];
        if (!stop) bad('transit_missing_ref', `stop ${id} is gone`, [pattern.id, id]);
        else if (badStops.has(id)) off(badStops.get(id)!);
        else if ((spec.mode === 'bus') !== (stop.kind === 'road'))
          if (spec.mode === 'bus')
            bad('transit_no_bus_lane', `stop ${id} is not on a bus lane`, [pattern.id, id]);
          else bad('transit_path_broken', `no track leads to stop ${id}`, [pattern.id, id]);
      }
    }
    if (line.off.length || !type) continue;

    const own = spec.patterns.map((pattern): CPattern => ({
      idx: -1,
      id: pattern.id,
      line: line.idx,
      stops: pattern.stops.map(({ stop, minDwellS = 0, timingPoint = false }) => ({
        stop: index.stop.get(stop)!,
        minDwellS,
        timingPoint,
      })),
      legs: [],
      service: pattern.service,
      ...(pattern.layoverS === undefined ? {} : { layoverS: pattern.layoverS }),
    }));
    const first = (pattern: CPattern): Point => stops[pattern.stops[0]!.stop]!;
    const last = (pattern: CPattern): Point => stops[pattern.stops.at(-1)!.stop]!;
    for (const [i, pattern] of spec.patterns.entries()) {
      if (spec.mode === 'bus') busPath(pattern, own[i]!, type.maxSpeedMps, bad);
      else if (pattern.path?.kind === 'roads')
        bad('transit_path_broken', `${pattern.id} of a rail line runs on roads`, [pattern.id]);
      else
        for (const problem of railLine(compiled.rail, plan, spec, pattern).problems)
          bad(...problem);
      turn(spec, pattern, own[i]!, own[(i + 1) % own.length]!, type.maxSpeedMps, bad);
      if (spec.mode !== 'bus' || !depot || typeof depot.points === 'string') continue;
      const { out, in: back } = depot.points;
      const reach = (from: Point[], to: Point[]) =>
        from.some((a) => to.some((b) => ways.route(a, b, type.maxSpeedMps, true)));
      if (!reach(out, [first(own[i]!)]) || !reach([last(own[i]!)], back))
        bad(
          'transit_depot_unreachable',
          `a bus cannot drive from depot ${depot.id} to ${pattern.id} and back`,
          [depot.id, pattern.id],
        );
    }
    if (line.off.length) continue;
    for (const pattern of own) {
      pattern.idx = patterns.length;
      patterns.push(pattern);
      line.patterns.push(pattern.idx);
      index.pattern.set(pattern.id, pattern.idx);
    }
  }

  function busPath(pattern: Pattern, out: CPattern, maxMps: number, bad: Report) {
    const points = out.stops.map(({ stop }) => stops[stop]!);
    if (pattern.path?.kind === 'rail') {
      bad('transit_path_broken', `${pattern.id} of a bus line runs on rails`, [pattern.id]);
      return;
    }
    if (pattern.path) {
      const roads = roadIndices(pattern.path.roads, pattern.id, bad);
      if (!roads) return;
      const legs = pathLegs(roads, points, compiled, ways, maxMps);
      if (legs) out.legs = legs;
      else
        bad('transit_path_broken', `the path of ${pattern.id} does not lead along its stops`, [
          pattern.id,
        ]);
      return;
    }
    for (let i = 1; i < points.length; i++) {
      const leg = ways.route(points[i - 1]!, points[i]!, maxMps, false);
      if (!leg) {
        bad(
          'transit_path_broken',
          `no way for a bus from ${points[i - 1]!.id} to ${points[i]!.id} in ${pattern.id}`,
          [pattern.id, points[i - 1]!.id, points[i]!.id],
        );
        return;
      }
      out.legs.push(leg);
    }
  }

  function roadIndices(ids: string[], pattern: string, bad: Report) {
    const gone = [...new Set(ids)].filter((id) => !compiled.index.road.has(id));
    for (const id of gone)
      bad('transit_missing_ref', `road ${id} of ${pattern} is gone`, [pattern, id]);
    return gone.length ? null : ids.map((id) => compiled.index.road.get(id)!);
  }

  function turn(
    spec: Line,
    pattern: Pattern,
    here: CPattern,
    onward: CPattern,
    maxMps: number,
    bad: Report,
  ) {
    if (!pattern.turn || !here.stops.length || !onward.stops.length) return;
    const from = stops[here.stops.at(-1)!.stop]!;
    const to = stops[onward.stops[0]!.stop]!;
    const broken = (message: string) => bad('transit_path_broken', message, [pattern.id]);
    if (pattern.turn.kind === 'sameStop') {
      if (from !== to) broken(`${pattern.id} turns at ${from.id}, but goes on at ${to.id}`);
      else here.turn = { kind: 'sameStop', legs: [] };
      return;
    }
    if (pattern.turn.kind === 'loop') {
      // A rail line's loop is its tracks, which its mover knows.
      if (spec.mode !== 'bus') {
        here.turn = { kind: 'loop', legs: [] };
        return;
      }
      const roads = pattern.turn.roads && roadIndices(pattern.turn.roads, pattern.id, bad);
      if (roads === null) return;
      const legs = roads
        ? pathLegs(roads, [from, to], compiled, ways, maxMps)
        : [ways.route(from, to, maxMps, true)];
      if (!legs?.[0]) broken(`${pattern.id} has no way round to ${to.id}`);
      else here.turn = { kind: 'loop', legs: [legs[0]] };
      return;
    }
    const { out, in: back } = pattern.turn;
    const gone = [...new Set([out, back])].filter((id) => !compiled.index.place.has(id));
    for (const id of gone)
      bad('transit_missing_ref', `gateway ${id} of ${pattern.id} is gone`, [pattern.id, id]);
    if (gone.length) return;
    const places = { out: compiled.index.place.get(out)!, in: compiled.index.place.get(back)! };
    if (spec.mode !== 'bus') {
      here.turn = { kind: 'gateway', ...places, legs: [] };
      return;
    }
    const best = (connectors: number[], way: (at: Point) => CLeg | null) =>
      connectors
        .map((idx) => way(compiled.connectors[idx]!))
        .filter((leg) => leg !== null)
        .sort((a, b) => a.driveS - b.driveS)[0];
    const off = best(compiled.places[places.out]!.connectorsIn, (at) =>
      ways.route(from, at, maxMps, true),
    );
    const on = best(compiled.places[places.in]!.connectorsOut, (at) =>
      ways.route(at, to, maxMps, true),
    );
    if (!off || !on) broken(`${pattern.id} has no way over gateways ${out} and ${back}`);
    else here.turn = { kind: 'gateway', ...places, legs: [off, on] };
  }

  const disruptions = compileDisruptions(city, plan, index, diagnostics);

  return {
    stops,
    lines,
    patterns,
    vehicleTypes,
    depots: depots.map(({ points, ...depot }) => ({
      ...depot,
      ...(typeof points === 'string' ? { out: [], in: [] } : plainPoints(points)),
    })),
    disruptions,
    linesOff: lines.filter((line) => line.off.length).length,
    index,
  };
}

/** The plan's disruptions that name something of the city; a warning for each of the others. */
export function compileDisruptions(
  city: Pick<City, 'rail'>,
  plan: OperationsPlan,
  index: Pick<CTransit['index'], 'stop' | 'line'>,
  diagnostics: Diagnostic[],
): Disruption[] {
  return (plan.disruptions ?? []).filter((disruption, i) => {
    const ids: [string, boolean][] = [];
    if ('line' in disruption) ids.push([disruption.line, index.line.has(disruption.line)]);
    if ('stop' in disruption) ids.push([disruption.stop, index.stop.has(disruption.stop)]);
    if (disruption.kind === 'blockTrack')
      ids.push([disruption.track, city.rail?.tracks[disruption.track] !== undefined]);
    const gone = ids.find(([, known]) => !known)?.[0];
    if (gone)
      diagnostics.push({
        severity: 'warning',
        code: 'transit_missing_ref',
        refs: [gone],
        message: `${DISRUPTION} ${i} names ${gone}, which is gone`,
      });
    return !gone;
  });
}
/** The start of the warnings of `compileDisruptions`. */
export const DISRUPTION = 'Disruption';

function plainPoints(points: { out: Point[]; in: Point[] }) {
  const plain = (list: Point[]) => list.map(({ lane, positionM }) => ({ lane, positionM }));
  return { out: plain(points.out), in: plain(points.in) };
}

function patternProblems(pattern: Pattern): [TransitProblem, string][] {
  const problems: [TransitProblem, string][] = [];
  // A train that names its tracks may pass through without a call.
  if (pattern.stops.length < 2 && !namesTracks(pattern))
    problems.push(['transit_few_stops', 'fewer than two stops']);
  if (pattern.stops.some(({ minDwellS = 0 }) => minDwellS < 0))
    problems.push(['transit_dwell_negative', 'a negative dwell']);
  const service = serviceProblem(pattern.service);
  if (service) problems.push(['transit_window_outside_day', service]);
  return problems;
}
