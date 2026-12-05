import { distance, headingAtDistance, nearestOnPolyline, pointAtDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { RailGraph, RailLine } from './rail';
import type { Diagnostic } from './types';

export const trainDefaults = {
  sbahn: { headwayS: 240, lengthM: 135, speedMps: 80 / 3.6 },
  mainline: { headwayS: 360, lengthM: 200, speedMps: 100 / 3.6 },
  tram: { headwayS: 360, lengthM: 36, speedMps: 50 / 3.6 },
  accelerationMps2: 0.8,
  dwellS: 40,
  carLengthM: 25,
};
/** The timetable repeats after it or a multiple of it, so a headway divides it. */
export const SERVICE_PERIOD_S = 720;
export type TrainKind = 'sbahn' | 'mainline' | 'tram';
export const serviceDwellS = (kind: TrainKind) => (kind === 'tram' ? 25 : trainDefaults.dwellS);
export const serviceCarLengthM = (kind: TrainKind) =>
  kind === 'tram' ? 9 : trainDefaults.carLengthM;
export type RailMode = 'train' | 'tram';
type Section = { track: number; forward: boolean; startM: number; endM: number };
export type Step = { track: number; forward: boolean };
type Phase = {
  timeS: number;
  durationS: number;
  positionM: number;
  speedMps: number;
  acceleration: number;
};
export interface TrainRoute {
  terminal?: number;
  turnaroundS?: number;
  id: string;
  /** Synthetic destinations describe the in-extract direction, never an invented mapped route. */
  destination?: string;
  from: number;
  to: number;
  kind: TrainKind;
  sections: Section[];
  lengthM: number;
  stops: { platform: string; name: string; positionM: number; arrivalS: number; haltM?: number }[];
  phases: Phase[];
  durationS: number;
  occupancy: { track: number; enterS: number; exitS: number }[];
}
export interface TrainTimetable {
  routes: TrainRoute[];
  periodS: number;
  departures: { route: number; timeS: number; requestedS: number }[];
  unused: string[];
  hash: string;
  /** Stateful only. The first shared block beyond each trailing switch. */
  merges?: number[];
}
export interface TrainTrackPose extends Vec2 {
  heading: number;
  track: number;
  trackM: number;
}
export interface TrainCar extends TrainTrackPose {
  lengthM: number;
  front: TrainTrackPose;
  rear: TrainTrackPose;
}
export interface TrainPose {
  id: string;
  route: number;
  kind: TrainKind;
  positionM: number;
  speedMps: number;
  centre: Vec2;
  cars: TrainCar[];
  occupied: number[];
  next: string;
}

function hash(value: string) {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Untagged paired running lines use the right-hand track in the local y-south frame. */
export function directions(rail: RailGraph) {
  return rail.tracks.map((t) => {
    if (t.preferredDirection && t.preferredDirection !== 'both') return t.preferredDirection;
    if (t.service || t.lengthM < 25) return 'both';
    const p = pointAtDistance(t.line, t.cumulative, t.lengthM / 2);
    const heading = headingAtDistance(t.line, t.cumulative, t.lengthM / 2);
    let nearest = 12,
      side = 0;

    for (const other of rail.tracks) {
      if (
        other === t ||
        other.service ||
        other.layer !== t.layer ||
        other.kind !== t.kind ||
        other.lengthM < 25
      )
        continue;

      const q = nearestOnPolyline(other.line, p);
      if (q.away < 2 || q.away >= nearest || q.along < 1 || q.along > other.lengthM - 1) continue;
      const angle = headingAtDistance(other.line, other.cumulative, q.along);
      if (Math.abs(Math.cos(angle - heading)) < 0.97) continue;
      nearest = q.away;
      side = Math.cos(heading) * (q.point.y - p.y) - Math.sin(heading) * (q.point.x - p.x);
    }
    return side > 0 ? 'backward' : side < 0 ? 'forward' : 'both';
  });
}

/** TASK-198: trams run over sidings and crossovers that join lines in the street (Freiburg's
 * Rotteckring is joined to the network by tracks so tagged), at the cost of a service track;
 * yards and spurs stay depot tracks. */
const tramService = (service: string | undefined) =>
  !service || service === 'siding' || service === 'crossover';

/** How far a route turns off the straight at the junctions it passes (nodes of three tracks or
 * more), from 15 m before each to 15 m after it, in radians: a line keeps straight on. */
function turning(rail: RailGraph, route: TrainRoute) {
  const heading = (s: Section, d: number) => {
    const t = rail.tracks[s.track]!,
      at = Math.max(0, Math.min(t.lengthM, s.forward ? d : t.lengthM - d));
    return headingAtDistance(t.line, t.cumulative, at) + (s.forward ? 0 : Math.PI);
  };
  let total = 0;
  for (let i = 1; i < route.sections.length; i++) {
    const a = route.sections[i - 1]!,
      b = route.sections[i]!,
      ta = rail.tracks[a.track]!;
    if (rail.nodes[a.forward ? ta.toNode : ta.fromNode]!.tracks.length < 3) continue;
    const delta = heading(b, 15) - heading(a, ta.lengthM - 15);
    total += Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta)));
  }
  return total;
}

/** The route from boundary `origin` over `path` to `node`, with its stops; no motion yet. */
function toRoute(
  rail: RailGraph,
  mode: RailMode,
  origin: number,
  node: number,
  path: Step[],
  line?: Pick<RailLine, 'kind' | 'calls'>,
): TrainRoute {
  let lengthM = 0;
  const sections = path.map((s) => {
    const startM = lengthM;
    lengthM += rail.tracks[s.track]!.lengthM;
    return { ...s, startM, endM: lengthM };
  });
  let stops: TrainRoute['stops'] = rail.platforms
    .filter(
      (p) =>
        p.mode === 'rail' &&
        p.station &&
        sections.some((s) => p.tracks.includes(rail.tracks[s.track]!.id)),
    )
    .map((p) => {
      const points =
        p.shape.kind === 'point'
          ? [p.shape.pos]
          : p.shape.kind === 'line'
            ? p.shape.line
            : p.shape.ring.slice(0, -1);
      const centre = {
        x: (Math.min(...points.map((p) => p.x)) + Math.max(...points.map((p) => p.x))) / 2,
        y: (Math.min(...points.map((p) => p.y)) + Math.max(...points.map((p) => p.y))) / 2,
      };
      const candidates = sections
        .filter((s) => p.tracks.includes(rail.tracks[s.track]!.id))
        .map((s) => {
          const track = rail.tracks[s.track]!,
            q = nearestOnPolyline(track.line, centre);
          return {
            away: q.away,
            positionM: s.startM + (s.forward ? q.along : track.lengthM - q.along),
          };
        })
        .sort((a, b) => a.away - b.away);
      return {
        platform: p.id,
        name: p.name,
        positionM: candidates[0]!.positionM,
        arrivalS: 0,
      };
    })
    .sort((a, b) => a.positionM - b.positionM);
  if (mode === 'tram') {
    stops.length = 0;
    for (const stop of rail.tramStops ?? []) {
      const candidates = stop.halts
        .flatMap((halt) =>
          sections
            .filter((s) => rail.tracks[s.track]!.id === halt.track)
            .map((s) => {
              const track = rail.tracks[s.track]!,
                q = nearestOnPolyline(track.line, halt.pos);
              return {
                away: q.away,
                positionM: s.startM + (s.forward ? q.along : track.lengthM - q.along),
              };
            }),
        )
        .sort((a, b) => a.away - b.away);
      if (candidates[0])
        stops.push({
          platform: stop.id,
          name: stop.name,
          positionM: candidates[0].positionM - trainDefaults.tram.lengthM / 2,
          haltM: candidates[0].positionM,
          arrivalS: 0,
        });
    }
    stops.sort((a, b) => a.positionM - b.positionM || a.platform.localeCompare(b.platform));
  }
  if (line) stops = stops.filter((s) => line.calls.includes(s.platform));
  const kind = line?.kind ?? (mode === 'tram' ? 'tram' : stops.length ? 'sbahn' : 'mainline');
  return {
    id: `${mode}:${rail.nodes[origin]!.id}>${rail.nodes[node]!.id}`,
    ...(mode === 'tram'
      ? { destination: `${stops.at(-1)?.name ?? rail.nodes[node]!.id} to city edge` }
      : {}),
    from: origin,
    to: node,
    kind,
    sections,
    lengthM,
    stops,
    phases: [],
    durationS: 0,
    occupancy: [],
  };
}

/** A route to buffers goes back the way it came. */
function turnBack(route: TrainRoute) {
  route.terminal = route.to;
  route.to = route.from;
  if (route.kind === 'tram') route.destination = 'Buffer terminal and return to city edge';
}

/** The node a step leaves, and the one it leads to. */
export const stepNodes = (rail: RailGraph, { track, forward }: Step): [number, number] => {
  const { fromNode, toNode } = rail.tracks[track]!;
  return forward ? [fromNode, toNode] : [toNode, fromNode];
};

/** The route along these tracks, between boundaries or to buffers and back, with its motion. */
export function routeAlong(
  rail: RailGraph,
  mode: RailMode,
  steps: Step[],
  line?: Pick<RailLine, 'kind' | 'calls'>,
): TrainRoute {
  const [from] = stepNodes(rail, steps[0]!),
    [, to] = stepNodes(rail, steps.at(-1)!);
  const route = toRoute(rail, mode, from, to, steps, line);
  if (rail.nodes[to]!.kind === 'buffer_stop') turnBack(route);
  motion(rail, route);
  return route;
}

/** TASK-454: the routes of the plan's lines, in their order. Two between the same ends are told
 * apart as `routesFor` does it, by the first stop the second adds. */
function routesOf(rail: RailGraph, mode: RailMode, lines: RailLine[]): TrainRoute[] {
  const routes: TrainRoute[] = [];
  const served = new Set<string>();
  for (const line of lines) {
    const route = routeAlong(rail, mode, line.steps, line);
    const { id } = route;
    const taken = () => routes.some((r) => r.id === route.id);
    const own = route.stops.find((s) => !served.has(s.platform))?.platform;
    if (taken() && own) route.id = `${id} via ${own}`;
    if (taken()) route.id = `${id} ${line.pattern}`;
    for (const s of route.stops) served.add(s.platform);
    routes.push(route);
  }
  return routes;
}

function routesFor(rail: RailGraph, mode: RailMode): TrainRoute[] {
  const allowed = directions(rail);
  const adjacency = new Map<string, number[]>();
  for (const c of rail.connections) {
    const key = `${c.node}/${c.from}`;
    const list = adjacency.get(key) ?? [];
    list.push(c.to);
    adjacency.set(key, list);
  }

  /** TASK-202: the cheapest tram paths from `start` on to each exit, or back to each entry
   * (`reverse`), keeping to its own track of a pair. Connections are symmetric, so the same
   * adjacency serves both ways. */
  const tramPaths = (start: Step, reverse: boolean) => {
    const permitted = (track: number, forward: boolean) => {
      const t = rail.tracks[track]!;
      return (
        t.kind === 'tram' &&
        tramService(t.service) &&
        (allowed[track] === 'both' || allowed[track] === (forward ? 'forward' : 'backward'))
      );
    };
    const ends: Step[][] = [];
    if (!permitted(start.track, start.forward)) return ends;
    const seen = new Set<string>();
    const queue = [{ ...start, cost: 0, path: [start] }];
    while (queue.length) {
      queue.sort((a, b) => a.cost - b.cost || a.track - b.track);
      const step = queue.shift()!,
        key = `${step.track}/${step.forward}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const t = rail.tracks[step.track]!,
        node = step.forward !== reverse ? t.toNode : t.fromNode;
      if (rail.nodes[node]!.boundary) ends.push(step.path);
      for (const next of adjacency.get(`${node}/${step.track}`) ?? []) {
        const n = rail.tracks[next]!,
          forward = reverse ? n.toNode === node : n.fromNode === node;
        if (!permitted(next, forward) || step.path.some((s) => s.track === next)) continue;
        queue.push({
          track: next,
          forward,
          cost: step.cost + n.lengthM + (n.service ? 100000 : 0),
          path: [...step.path, { track: next, forward }],
        });
      }
    }
    return ends;
  };

  /** TASK-202: each origin keeps only its straightest line, so a branch or a parallel line that
   * no origin's straightest line takes had no tram (Freiburg's Rotteckring and the Kronenstraße
   * line out of the centre). Each mapped halt still unserved gets a route if a tram can pass it
   * from one boundary to another: of the routes from any entry through the halt to any exit, the
   * one serving the most unserved stops, then the straightest, then the shortest; until no route
   * adds a stop. */
  const coverStops = (chosen: TrainRoute[]) => {
    const served = new Set(chosen.flatMap((r) => r.stops.map((s) => s.platform)));
    const trackIndex = new Map(rail.tracks.map((t) => [t.id, t.idx]));
    const pool: { route: TrainRoute; turning: number }[] = [];
    for (const stop of rail.tramStops ?? []) {
      if (served.has(stop.id)) continue;
      for (const halt of stop.halts) {
        // A halt may name a track an edit removed; it has nothing to serve.
        const track = trackIndex.get(halt.track);
        if (track === undefined) continue;
        for (const forward of [true, false]) {
          const start = { track, forward };
          const exits = tramPaths(start, false);
          for (const entry of tramPaths(start, true))
            for (const exit of exits) {
              const path = [...entry].reverse().concat(exit.slice(1));
              if (new Set(path.map((s) => s.track)).size < path.length) continue;
              const first = rail.tracks[path[0]!.track]!,
                last = rail.tracks[path.at(-1)!.track]!;
              const route = toRoute(
                rail,
                mode,
                path[0]!.forward ? first.fromNode : first.toNode,
                path.at(-1)!.forward ? last.toNode : last.fromNode,
                path,
              );
              pool.push({ route, turning: turning(rail, route) });
            }
        }
      }
    }
    for (;;) {
      const gain = (r: TrainRoute) => r.stops.filter((s) => !served.has(s.platform)).length;
      const best = pool
        .filter((c) => gain(c.route))
        .sort(
          (a, b) =>
            gain(b.route) - gain(a.route) ||
            a.turning - b.turning ||
            a.route.lengthM - b.route.lengthM ||
            a.route.id.localeCompare(b.route.id),
        )[0]?.route;
      if (!best) return;
      if (chosen.some((r) => r.id === best.id))
        best.id += ` via ${best.stops.find((s) => !served.has(s.platform))!.platform}`;
      motion(rail, best);
      chosen.push(best);
      for (const s of best.stops) served.add(s.platform);
    }
  };

  const routes: TrainRoute[] = [];
  for (const origin of rail.nodes.filter((n) => n.boundary)) {
    // Dijkstra over oriented sections, never a node-only search (which could reverse at a switch).
    const queue: {
      track: number;
      forward: boolean;
      cost: number;
      path: { track: number; forward: boolean }[];
    }[] = [];
    const push = (
      track: number,
      node: number,
      cost: number,
      path: { track: number; forward: boolean }[],
    ) => {
      const t = rail.tracks[track]!,
        forward = t.fromNode === node;
      if (
        (mode === 'tram' ? t.kind !== 'tram' || !tramService(t.service) : t.kind === 'tram') ||
        (t.preferredDirection &&
          t.preferredDirection !== 'both' &&
          t.preferredDirection !== (forward ? 'forward' : 'backward'))
      )
        return;
      if (path.some((s) => s.track === track)) return;
      queue.push({
        track,
        forward,
        cost:
          cost +
          t.lengthM *
            (allowed[track] !== 'both' && allowed[track] !== (forward ? 'forward' : 'backward')
              ? 100
              : 1) +
          (t.service ? 100000 : 0),
        path: [...path, { track, forward }],
      });
    };
    for (const i of origin.tracks) push(i, origin.idx, 0, []);
    const seen = new Set<string>();
    let terminalRoute: TrainRoute | undefined,
      through = false;
    // TASK-198: a tram line runs on across the centre, keeping to its own track and straight on
    // at the junctions, rather than to the nearest edge.
    const tramRoutes: TrainRoute[] = [];
    while (queue.length) {
      queue.sort((a, b) => a.cost - b.cost || a.track - b.track);
      const step = queue.shift()!,
        key = `${step.track}/${step.forward}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const t = rail.tracks[step.track]!,
        node = step.forward ? t.toNode : t.fromNode;
      if (
        node !== origin.idx &&
        (rail.nodes[node]!.boundary || rail.nodes[node]!.kind === 'buffer_stop')
      ) {
        const wrong = step.path.reduce(
          (sum, s) =>
            sum +
            (allowed[s.track] !== 'both' &&
            allowed[s.track] !== (s.forward ? 'forward' : 'backward')
              ? rail.tracks[s.track]!.lengthM
              : 0),
          0,
        );
        const total = step.path.reduce((sum, s) => sum + rail.tracks[s.track]!.lengthM, 0);
        // TASK-198: a tram keeps to its own track of a pair; a train may run against the
        // geometry for up to 15% of its path.
        if (wrong > total * (mode === 'tram' ? 0 : 0.15)) continue;
        const route = toRoute(rail, mode, origin.idx, node, step.path),
          { kind, lengthM } = route;
        if (rail.nodes[node]!.kind === 'buffer_stop') {
          if (
            lengthM <= trainDefaults[kind].lengthM ||
            step.path.some(
              (s) =>
                rail.tracks[s.track]!.preferredDirection &&
                rail.tracks[s.track]!.preferredDirection !== 'both',
            )
          )
            continue;
          turnBack(route);
          if (!terminalRoute) {
            motion(rail, route);
            terminalRoute = route;
          }
          continue;
        }
        motion(rail, route);
        through = true;
        if (mode === 'tram') {
          tramRoutes.push(route);
          continue;
        }
        routes.push(route);
        break;
      }
      for (const next of adjacency.get(`${node}/${step.track}`) ?? [])
        push(next, node, step.cost, step.path);
    }
    if (tramRoutes.length)
      routes.push(
        tramRoutes
          .map((route) => ({ route, turning: turning(rail, route) }))
          .sort(
            (a, b) =>
              a.turning - b.turning ||
              a.route.lengthM - b.route.lengthM ||
              a.route.id.localeCompare(b.route.id),
          )[0]!.route,
      );
    if (!through && terminalRoute) routes.push(terminalRoute);
  }
  const used = new Set<string>();
  const throughRoutes = routes.filter((r) => r.terminal === undefined);
  const services = throughRoutes.length ? throughRoutes : routes;
  const chosen = services
    .sort(
      (a, b) =>
        Number(b.kind === 'sbahn') - Number(a.kind === 'sbahn') ||
        b.lengthM - a.lengthM ||
        a.id.localeCompare(b.id),
    )
    .filter((r) => {
      // TASK-198: tram lines share the street's trunk; a tram route stays if it serves track no
      // longer route does. The reservations keep their bodies apart.
      const shared = r.sections.filter((s) => used.has(`${s.track}/${s.forward}`)).length;
      if (r.kind === 'tram' ? shared === r.sections.length : shared) return false;
      for (const s of r.sections) used.add(`${s.track}/${s.forward}`);
      return true;
    });
  if (mode === 'tram') coverStops(chosen);
  return chosen;
}

function motion(
  rail: RailGraph,
  route: TrainRoute,
  options: { startM?: number; startStopped?: boolean; skipOccupancy?: boolean } = {},
) {
  const defaults = trainDefaults[route.kind],
    half = defaults.lengthM / 2,
    a = route.kind === 'tram' ? 1 : trainDefaults.accelerationMps2;
  const startM = options.startM ?? -half;
  const endM = route.terminal === undefined ? route.lengthM + half : route.lengthM - half;
  const marks = [
    ...new Set([
      startM,
      endM,
      ...route.sections.flatMap((s) => [s.startM, s.endM]),
      ...route.stops.map((s) => s.positionM),
    ]),
  ]
    .filter((p) => p >= startM && p <= endM)
    .sort((a, b) => a - b);
  const limit = (s: Section) =>
    route.kind === 'tram'
      ? Math.min(rail.tracks[s.track]!.maxSpeedMps ?? defaults.speedMps, defaults.speedMps)
      : (rail.tracks[s.track]!.maxSpeedMps ?? defaults.speedMps);
  const speeds = marks.map((p) =>
    (options.startStopped && p === startM) ||
    (route.terminal !== undefined && p === endM) ||
    route.stops.some((s) => s.positionM === p)
      ? 0
      : Math.min(
          ...route.sections.filter((s) => p >= s.startM && p <= s.endM).map(limit),
          p < 0
            ? limit(route.sections[0]!)
            : p > route.lengthM
              ? limit(route.sections.at(-1)!)
              : Infinity,
        ),
  );
  for (let i = 1; i < marks.length; i++)
    speeds[i] = Math.min(
      speeds[i]!,
      Math.sqrt(speeds[i - 1]! ** 2 + 2 * a * (marks[i]! - marks[i - 1]!)),
    );
  for (let i = marks.length - 2; i >= 0; i--)
    speeds[i] = Math.min(
      speeds[i]!,
      Math.sqrt(speeds[i + 1]! ** 2 + 2 * a * (marks[i + 1]! - marks[i]!)),
    );
  let timeS = 0;
  const add = (positionM: number, speedMps: number, acceleration: number, durationS: number) => {
    if (durationS > 1e-9) {
      route.phases.push({ timeS, durationS, positionM, speedMps, acceleration });
      timeS += durationS;
    }
  };
  for (let i = 0; i < marks.length - 1; i++) {
    const x = marks[i]!,
      end = marks[i + 1]!,
      u = speeds[i]!,
      v = speeds[i + 1]!;
    const stop = route.stops.find((s) => s.positionM === x);
    if (stop) {
      stop.arrivalS = timeS;
      add(x, 0, 0, serviceDwellS(route.kind));
    }
    const section =
      route.sections.find((s) => (x + end) / 2 >= s.startM && (x + end) / 2 <= s.endM) ??
      (x < 0 ? route.sections[0]! : route.sections.at(-1)!);
    const peak = Math.min(limit(section), Math.sqrt(a * (end - x) + (u * u + v * v) / 2));
    const up = Math.max(0, (peak * peak - u * u) / (2 * a)),
      down = Math.max(0, (peak * peak - v * v) / (2 * a));
    add(x, u, a, (peak - u) / a);
    add(x + up, peak, 0, Math.max(0, end - x - up - down) / peak);
    add(end - down, peak, -a, (peak - v) / a);
  }
  if (route.terminal !== undefined) {
    const outward = [...route.phases];
    route.turnaroundS = timeS;
    add(endM, 0, 0, serviceDwellS(route.kind));
    if (route.kind === 'tram') {
      const terminalStop = route.stops.find((s) => s.positionM === endM);
      if (terminalStop) terminalStop.arrivalS = route.turnaroundS;
      const returning: TrainRoute = {
        id: route.id,
        kind: route.kind,
        from: route.terminal,
        to: route.from,
        lengthM: route.lengthM,
        sections: [...route.sections].reverse().map((s) => ({
          ...s,
          forward: !s.forward,
          startM: route.lengthM - s.endM,
          endM: route.lengthM - s.startM,
        })),
        stops: route.stops
          .map((s) => ({
            ...s,
            positionM: route.lengthM - s.haltM! - half,
            haltM: route.lengthM - s.haltM!,
            arrivalS: 0,
          }))
          .filter((s) => s.positionM >= half)
          .sort((a, b) => a.positionM - b.positionM),
        phases: [],
        durationS: 0,
        occupancy: [],
      };
      motion(rail, returning, { startM: half, startStopped: true, skipOccupancy: true });
      const returnStartS = timeS;
      for (const p of returning.phases)
        add(route.lengthM - p.positionM, -p.speedMps, -p.acceleration, p.durationS);
      route.stops.push(
        ...returning.stops.map((s) => ({
          ...s,
          positionM: route.lengthM - s.positionM,
          haltM: route.lengthM - s.haltM!,
          arrivalS: returnStartS + s.arrivalS,
        })),
      );
    } else {
      for (const p of outward.reverse()) {
        const at = p.positionM + p.speedMps * p.durationS + 0.5 * p.acceleration * p.durationS ** 2;
        add(at, -(p.speedMps + p.acceleration * p.durationS), p.acceleration, p.durationS);
      }
    }
  }
  route.durationS = timeS;
  if (route.terminal !== undefined && route.kind !== 'tram')
    route.stops.push(
      ...route.stops.map((s) => ({
        ...s,
        arrivalS: timeS - s.arrivalS - serviceDwellS(route.kind),
      })),
    );
  route.stops.sort((a, b) => a.arrivalS - b.arrivalS);
  if (options.skipOccupancy) return;
  route.occupancy = route.sections.map((s) => ({
    track: s.track,
    enterS: timeAt(route, s.startM - half),
    exitS:
      route.terminal !== undefined
        ? route.kind === 'tram'
          ? timeOnReturn(route, s.startM - half)
          : timeS - timeAt(route, s.startM - half)
        : timeAt(route, s.endM + half, true),
  }));
}

function timeOnReturn(route: TrainRoute, positionM: number) {
  for (const p of [...route.phases].reverse()) {
    if (p.timeS < route.turnaroundS! + serviceDwellS(route.kind)) continue;
    const end = p.positionM + p.speedMps * p.durationS + 0.5 * p.acceleration * p.durationS ** 2;
    if (
      positionM < Math.min(p.positionM, end) - 1e-7 ||
      positionM > Math.max(p.positionM, end) + 1e-7
    )
      continue;
    if (p.speedMps === 0 && p.acceleration === 0) return p.timeS + p.durationS;
    const velocity = -Math.sqrt(
      Math.max(0, p.speedMps ** 2 + 2 * p.acceleration * (positionM - p.positionM)),
    );
    return (
      p.timeS +
      (p.acceleration
        ? (velocity - p.speedMps) / p.acceleration
        : (positionM - p.positionM) / p.speedMps)
    );
  }
  throw Error(`Position outside returning tram motion: ${positionM}`);
}

function timeAt(route: TrainRoute, positionM: number, last = false) {
  const outward = route.phases.filter(
    (p) => route.turnaroundS === undefined || p.timeS < route.turnaroundS,
  );
  const phases = last ? [...outward].reverse() : outward;
  for (const p of phases) {
    const end = p.positionM + p.speedMps * p.durationS + 0.5 * p.acceleration * p.durationS ** 2;
    if (positionM < p.positionM - 1e-7 || positionM > end + 1e-7) continue;
    if (p.speedMps === 0 && p.acceleration === 0) return p.timeS + (last ? p.durationS : 0);
    const speed = Math.sqrt(
      Math.max(0, p.speedMps ** 2 + 2 * p.acceleration * (positionM - p.positionM)),
    );
    return (
      p.timeS +
      (Math.abs(p.acceleration) > 0
        ? (speed - p.speedMps) / p.acceleration
        : (positionM - p.positionM) / p.speedMps)
    );
  }
  throw Error(`Position outside train motion: ${positionM}`);
}

/** When in its headway a route asks to depart: by its id, or by the id salted. */
export const offsetOf = (id: string, headwayS: number, attempt = 0) =>
  parseInt(hash(attempt === 0 ? id : `${id}#${attempt}`), 16) % headwayS;

/** A periodic reservation table includes the entire body and both sides of the cycle seam.
 * A conflicting departure waits outside the map; no in-map waiting or frame history is needed. */
export function buildTimetable(
  rail: RailGraph,
  mode: RailMode = 'train',
  given?: TrainRoute[],
): TrainTimetable {
  const lines = given
    ? undefined
    : rail.lines?.filter(({ kind }) => (kind === 'tram') === (mode === 'tram'));
  const routes = given ?? (lines ? routesOf(rail, mode, lines) : routesFor(rail, mode));
  const headwayOf = (route: number) =>
    lines?.[route]!.headwayS ?? trainDefaults[routes[route]!.kind].headwayS;
  let periodS = SERVICE_PERIOD_S;
  let departures: TrainTimetable['departures'];
  // Departure offsets come from the route ids. When they do not fit in the period, other offsets
  // (the ids salted) are tried before the period grows and the service thins: an id change alone
  // (a rebuilt project renumbering its rail nodes) halved Freiburg's trams (TASK-214). The first
  // attempt is the plain id, so every timetable that fitted before is unchanged. Lines of the plan
  // name their own offsets (TASK-454), which are tried first.
  const offsetAttempts = 16;
  for (let attempt = 0; ; attempt++) {
    if (attempt === offsetAttempts) {
      attempt = 0;
      periodS += SERVICE_PERIOD_S;
    }
    departures = [];
    const reservations: { enter: number; exit: number }[][] = rail.tracks.map(() => []);
    const requests = routes
      .flatMap((r, route) => {
        const headway = headwayOf(route),
          offset =
            attempt === 0 && lines ? lines[route]!.offsetS : offsetOf(r.id, headway, attempt);
        return Array.from({ length: SERVICE_PERIOD_S / headway }, (_, i) => ({
          route,
          requestedS: offset + i * headway,
        }));
      })
      .sort((a, b) => a.requestedS - b.requestedS || a.route - b.route);
    let fits = true;
    for (const request of requests) {
      const route = routes[request.route]!;
      let start = request.requestedS;
      for (;;) {
        let next = start;
        for (const block of route.occupancy) {
          if (block.exitS - block.enterS >= periodS) {
            next = Infinity;
            break;
          }
          const enter = start + block.enterS,
            exit = start + block.exitS;
          for (const other of reservations[block.track]!) {
            const cycle = Math.floor((enter - other.enter) / periodS);
            for (const k of [cycle - 1, cycle, cycle + 1])
              if (
                enter < other.exit + k * periodS + 0.01 &&
                exit > other.enter + k * periodS - 0.01
              )
                next = Math.max(next, other.exit + k * periodS + 0.02 - block.enterS);
          }
        }
        if (next === start) break;
        start = next;
        if (start >= periodS) {
          fits = false;
          break;
        }
      }
      if (!fits) break;
      departures.push({ ...request, timeS: start });
      for (const block of route.occupancy)
        reservations[block.track]!.push({ enter: start + block.enterS, exit: start + block.exitS });
    }
    if (fits) break;
  }
  const used = new Set(routes.flatMap((r) => r.sections.map((s) => s.track)));
  const table = {
    routes,
    periodS,
    departures,
    unused: rail.tracks.filter((t) => !used.has(t.idx)).map((t) => t.id),
  };
  // The hash covers what the timetable decides (routes, stops, departures), with times to 0.01 s.
  // Raw floats would not do: the same import in a browser and in Node differs by about 1e-9 m in
  // projected coordinates, so hashing every float made one timetable look like two.
  const cs = (v: number) => Math.round(v * 100) / 100;
  const canonical = {
    periodS,
    routes: routes.map((r) => [
      r.id,
      r.kind,
      r.terminal ?? null,
      r.sections.map((s) => [s.track, s.forward]),
      r.stops.map((s) => [s.platform, cs(s.arrivalS)]),
      cs(r.durationS),
    ]),
    departures: departures.map((d) => [d.route, cs(d.timeS), d.requestedS]),
    unused: table.unused,
  };
  return { ...table, hash: hash(JSON.stringify(canonical)) };
}
const cache = new WeakMap<RailGraph, TrainTimetable>();
export function trainTimetable(rail: RailGraph) {
  let table = cache.get(rail);
  if (!table) {
    table = buildTimetable(rail);
    cache.set(rail, table);
  }
  return table;
}

interface BranchSwitch {
  facing: boolean;
  node: number;
  /** The last common track into a split, or the first common track out of a merge. */
  track: number;
  routes: number[];
}

/** A directed stem with several served legs. Alternative paths to and from the same ends
 * (such as a station's passing loop) do not make a branching service. */
export function railBranchSwitches(rail: RailGraph, table: TrainTimetable): BranchSwitch[] {
  const served = new Set(table.departures.map((d) => d.route));
  const travel = new Uint8Array(rail.tracks.length);
  const switches = new Map<number, BranchSwitch & { legs: Set<number>; directed: boolean }>();
  for (const [r, route] of table.routes.entries()) {
    if (!served.has(r)) continue;
    const { sections, kind } = route;
    for (const { track, forward } of sections)
      travel[track]! |= route.terminal === undefined ? (forward ? 1 : 2) : 3;
    // A terminal's return is not a second branch: its timetable has just one run.
    if (route.terminal !== undefined) continue;
    const directed = ({ track, forward }: Step) => {
      const tagged = rail.tracks[track]!.preferredDirection;
      // Served street trams already establish their direction. For other rail, do not plan
      // across an untagged turnout based on the geometric guess in the path finder.
      return tagged
        ? tagged === 'both' || tagged === (forward ? 'forward' : 'backward')
        : kind === 'tram';
    };
    for (let i = 1; i < sections.length; i++) {
      const from = sections[i - 1]!,
        to = sections[i]!;
      const node = stepNodes(rail, to)[0];
      if (rail.nodes[node]!.tracks.length < 3) continue;
      for (const facing of [true, false]) {
        const [stem, leg] = facing ? [from, to] : [to, from];
        const key = stem.track * 4 + Number(stem.forward) * 2 + Number(facing);
        let junction = switches.get(key);
        if (!junction) {
          junction = {
            facing,
            node,
            track: stem.track,
            routes: [],
            legs: new Set(),
            directed: true,
          };
          switches.set(key, junction);
        }
        junction.routes.push(r);
        junction.legs.add(leg.track);
        junction.directed &&= directed(from) && directed(to);
      }
    }
  }
  return [...switches.values()]
    .filter(({ facing, track, routes, legs, directed }) => {
      if (!directed || travel[track] === 3 || legs.size < 2) return false;
      const first = table.routes[routes[0]!]!;
      return routes.some((i) => {
        const { from, to } = table.routes[i]!;
        return to !== first.to || (!facing && from !== first.from);
      });
    })
    .map(({ facing, node, track, routes }) => ({ facing, node, track, routes }));
}

const statefulTables = new WeakMap<TrainTimetable, TrainTimetable>();
const cyclePhase = (s: number, period: number) => ((s % period) + period) % period;
const centiseconds = (s: number) => Math.round(s * 100) / 100;

function interleaveBranches(rail: RailGraph, table: TrainTimetable): TrainTimetable {
  const switches = railBranchSwitches(rail, table);
  if (!switches.length) return table;

  const requests = table.routes.map(() => [] as number[]);
  for (const { route, requestedS } of table.departures) requests[route]!.push(requestedS);
  requests.forEach((times) => times.sort((a, b) => a - b));
  const phases = new Map<number, number>();
  const merges: number[] = [];
  // Schedule splits before feeders, and simpler merges before larger ones. Don't move a
  // route off an earlier trunk's slots to fill a later trunk's slots.
  switches.sort((a, b) => Number(b.facing) - Number(a.facing) || a.routes.length - b.routes.length);
  for (const { facing, track, routes } of switches) {
    const count = requests[routes[0]!]!.length;
    const headway = table.periodS / count;
    if (
      routes.some((r) => {
        const list = requests[r]!;
        return (
          list.length !== count || list.some((s, i) => Math.abs(s - list[0]! - i * headway) > 0.01)
        );
      })
    )
      continue;

    if (!facing) merges.push(track);
    const slots = routes.map((route) => ({
      route,
      travelS: centiseconds(
        table.routes[route]!.occupancy.find((span) => span.track === track)!.enterS,
      ),
      oldS: requests[route]![0]!,
      fixedS: phases.get(route),
    }));
    const anchor =
      slots.find((slot) => slot.fixedS !== undefined) ??
      slots.reduce((first, slot) => (slot.oldS < first.oldS ? slot : first));
    const anchorS = (anchor.fixedS ?? anchor.oldS) + anchor.travelS;
    const gapS = headway / slots.length;
    const taken = new Set<number>();
    const incompatible = slots.some(({ fixedS, travelS }) => {
      if (fixedS === undefined) return false;
      const position = (fixedS + travelS - anchorS) / gapS;
      const nearest = Math.round(position);
      const index = cyclePhase(nearest, slots.length);
      if (Math.abs(position - nearest) * gapS > 0.02 || taken.has(index)) return true;
      taken.add(index);
      return false;
    });
    if (incompatible) continue;
    taken.add(0);
    if (anchor.fixedS === undefined) phases.set(anchor.route, anchor.oldS);
    let index = 0;
    for (const { route, travelS, fixedS } of slots) {
      if (fixedS !== undefined || route === anchor.route) continue;
      while (taken.has(index)) index++;
      phases.set(route, cyclePhase(centiseconds(anchorS + index * gapS - travelS), headway));
      taken.add(index);
    }
  }
  if (!phases.size) return table;
  const departures = table.departures.map((d) => {
    const phase = phases.get(d.route);
    if (phase === undefined) return d;
    const list = requests[d.route]!;
    const headway = table.periodS / list.length;
    const run = Math.round((d.requestedS - list[0]!) / headway);
    const timeS = centiseconds(phase + run * headway);
    return { route: d.route, timeS, requestedS: timeS };
  });
  return {
    ...table,
    departures,
    merges,
    hash: hash(JSON.stringify([table.hash, [...phases], merges])),
  };
}

/** Branch slots are requests for the stateful mover; no wait can change the route of a run. */
export function statefulRailTimetable(rail: RailGraph, table: TrainTimetable): TrainTimetable {
  let result = statefulTables.get(table);
  if (!result) {
    result = interleaveBranches(rail, table);
    statefulTables.set(table, result);
  }
  return result;
}

/** Length along the track beside the call, not along the edge of the platform. Sample the
 * outline at metre intervals so that sparsely mapped corners also work on curves. */
function platformLength(
  rail: RailGraph,
  route: TrainRoute,
  points: readonly Vec2[],
  atM: number,
): number {
  const windowM = route.kind === 'tram' ? 80 : 300;
  const sections = route.sections.filter(
    (s) => s.startM <= atM + windowM && s.endM >= atM - windowM,
  );
  let fromM = Infinity;
  let toM = -Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const samples = Math.max(1, Math.ceil(distance(a, b)));
    for (let j = 0; j <= samples; j++) {
      const p = { x: a.x + ((b.x - a.x) * j) / samples, y: a.y + ((b.y - a.y) * j) / samples };
      for (const section of sections) {
        const track = rail.tracks[section.track]!;
        const near = nearestOnPolyline(track.line, p);
        if (near.away > 6) continue;
        const m = section.startM + (section.forward ? near.along : track.lengthM - near.along);
        if (Math.abs(atM - m) > windowM) continue;
        fromM = Math.min(fromM, m);
        toM = Math.max(toM, m);
      }
    }
  }
  return toM - fromM;
}

/** One warning per call of a compiled train route. A point or missing outline does not give a
 * length. The mover is unchanged, including the length it uses for crossings and blocks. */
export function railPlatformWarnings(rail: RailGraph): Diagnostic[] {
  const platforms = new Map(rail.platforms.map(({ id, shape }) => [id, shape]));
  const outline = (id: string) => {
    const shape = platforms.get(id);
    return shape?.kind === 'line' ? shape.line : shape?.kind === 'polygon' ? shape.ring : undefined;
  };
  const drawings = new Map(rail.tramStops?.map(({ id, platform }) => [id, platform]));
  const routes = [...trainTimetable(rail).routes, ...buildTimetable(rail, 'tram').routes];
  return routes.flatMap((route) =>
    route.stops.flatMap(({ platform, positionM, name }) => {
      const drawing = drawings.get(platform);
      const points =
        drawing?.kind === 'generated' ? drawing.ring : outline(drawing?.platform ?? platform);
      if (!points) return [];
      const lengthM = platformLength(rail, route, points, positionM);
      const trainM = trainDefaults[route.kind].lengthM;
      return lengthM > 0 && lengthM < trainM
        ? [
            {
              severity: 'warning' as const,
              code: 'rail_platform_short',
              message: `${name}: drawn platform about ${Math.round(lengthM)} m for a ${trainM} m ${route.kind === 'tram' ? 'tram' : 'train'} (${route.id}).`,
              refs: [platform, route.id],
            },
          ]
        : [];
    }),
  );
}

export function trainPoint(rail: RailGraph, route: TrainRoute, positionM: number): TrainTrackPose {
  const s =
    route.sections.find((s) => positionM >= s.startM && positionM <= s.endM) ??
    (positionM < 0 ? route.sections[0]! : route.sections.at(-1)!);
  const t = rail.tracks[s.track]!,
    along = Math.max(0, Math.min(t.lengthM, positionM - s.startM));
  const trackM = s.forward ? along : t.lengthM - along;
  const p = pointAtDistance(t.line, t.cumulative, trackM);
  const heading = headingAtDistance(t.line, t.cumulative, trackM) + (s.forward ? 0 : Math.PI);
  // Ends outside the imported map extend tangentially; cars enter and leave without piling up.
  const extra =
    positionM < 0 ? positionM : positionM > route.lengthM ? positionM - route.lengthM : 0;
  return {
    x: p.x + Math.cos(heading) * extra,
    y: p.y + Math.sin(heading) * extra,
    heading,
    track: s.track,
    trackM,
  };
}

/** TASK-454: one train in service, by its departure and the cycle of the timetable. */
export interface RailRun {
  departure: number;
  cycle: number;
  /** The timetable's age at its position: negative before it enters the map. */
  ageS: number;
  /** Seconds behind the timetable. */
  delayS: number;
  /** Standing for something other than a stop. */
  held: boolean;
}
/** A call a train has not left yet. */
export interface RailCall {
  /** Index of the route's stops. */
  stop: number;
  /** The timetable's arrival, and the arrival and departure as they happened or are expected. */
  plannedS: number;
  arrivalS: number;
  departureS: number;
}
/** Why a train does not go on: the cause (`HoldCause` of `sim/trains`, or its stop), the rail track,
 * the two tracks of a fouling place or the crossing's nodes in question by id, and the train in
 * the way. */
export interface TrainHeld {
  cause: 'stop' | 'block' | 'zone' | 'order' | 'yield' | 'queue' | 'closed' | 'crossing';
  at: string[];
  by: string | null;
}
/** TASK-454: a train with a state of its own, in the map or due and waiting outside it. */
export interface TrainStatus {
  id: string;
  departure: number;
  cycle: number;
  route: number;
  outside: boolean;
  delayS: number;
  /** Since when it has not moved, null while it moves. */
  stoodS: number | null;
  held: TrainHeld | null;
  calls: RailCall[];
}
/** A train that has stood this long is reported, by name and cause; it is never moved. */
export const STANDING_REPORT_S = 1800;
export const longStanding = (runs: readonly TrainStatus[], timeS: number) =>
  runs.filter((run) => run.stoodS !== null && timeS - run.stoodS > STANDING_REPORT_S);

/** TASK-454: the trains at one time, as their readers see them: a run's mover, or the timetable
 * itself where nothing runs (`plannedTrains`). */
export interface RailService {
  readonly table: TrainTimetable;
  runs(): RailRun[];
  poses(): TrainPose[];
  calls(run: RailRun): RailCall[];
}

/** The id of a run, the same on every mover. */
export const trainRunId = (
  table: TrainTimetable,
  { departure, cycle }: Pick<RailRun, 'departure' | 'cycle'>,
) => {
  const { route, requestedS } = table.departures[departure]!;
  return `${table.routes[route]!.id}/${requestedS}/${cycle}`;
};

/** The runs the timetable has in the map at `timeS`. */
export function plannedRuns(table: TrainTimetable, timeS: number): RailRun[] {
  const result: RailRun[] = [];
  for (const [departureIndex, departure] of table.departures.entries()) {
    const route = table.routes[departure.route]!,
      newest = Math.floor((timeS - departure.timeS) / table.periodS);
    for (
      let cycle = newest;
      cycle >= newest - Math.ceil(route.durationS / table.periodS);
      cycle--
    ) {
      const ageS = timeS - departure.timeS - cycle * table.periodS;
      if (ageS < 0 || ageS >= route.durationS) continue;
      result.push({ departure: departureIndex, cycle, ageS, delayS: 0, held: false });
    }
  }
  return result;
}

/** A run's calls by the timetable, put back by its delay. */
export function plannedCalls(table: TrainTimetable, run: RailRun): RailCall[] {
  const departure = table.departures[run.departure]!,
    route = table.routes[departure.route]!,
    startS = departure.timeS + run.cycle * table.periodS,
    dwellS = serviceDwellS(route.kind);
  return route.stops.flatMap((s, stop) => {
    if (run.ageS >= s.arrivalS + dwellS) return [];
    const plannedS = startS + s.arrivalS,
      arrivalS = plannedS + run.delayS;
    return [{ stop, plannedS, arrivalS, departureS: arrivalS + dwellS }];
  });
}

export function trainsAt(rail: RailGraph, table: TrainTimetable, timeS: number): TrainPose[] {
  return plannedRuns(table, timeS).flatMap(
    (run) => trainPoseAt(rail, table, run.departure, run.cycle, run.ageS) ?? [],
  );
}

/** Samples one occurrence at its controlled service age, independently of wall-clock history. */
export function trainPoseAt(
  rail: RailGraph,
  table: TrainTimetable,
  departureIndex: number,
  k: number,
  age: number,
): TrainPose | null {
  const departure = table.departures[departureIndex]!,
    route = table.routes[departure.route]!;
  if (age < 0 || age >= route.durationS) return null;
  const phase = route.phases.find((p) => age >= p.timeS && age < p.timeS + p.durationS)!;
  const dt = age - phase.timeS,
    positionM = phase.positionM + phase.speedMps * dt + 0.5 * phase.acceleration * dt * dt;
  const length = trainDefaults[route.kind].lengthM,
    count = Math.ceil(length / serviceCarLengthM(route.kind)),
    pitch = length / count;
  const occupied = route.sections
    .filter((s) => positionM + length / 2 > s.startM && positionM - length / 2 < s.endM)
    .map((s) => s.track);
  const reverse =
    route.turnaroundS !== undefined && age >= route.turnaroundS + serviceDwellS(route.kind);
  const cars = Array.from({ length: count }, (_, i) => {
    const at = positionM + (reverse ? -1 : 1) * (length / 2 - pitch * (i + 0.5));
    const from = Math.max(0, at - pitch / 2),
      to = Math.min(route.lengthM, at + pitch / 2);
    if (to - from <= 0.7) return null;
    const middle = (from + to) / 2;
    const p = trainPoint(rail, route, middle),
      front = trainPoint(rail, route, middle + (to - from) * 0.4),
      rear = trainPoint(rail, route, middle - (to - from) * 0.4);
    return {
      ...p,
      front,
      rear,
      heading: Math.atan2(front.y - rear.y, front.x - rear.x) + (reverse ? Math.PI : 0),
      lengthM: to - from - 0.7,
    };
  }).filter((car): car is TrainCar => car !== null);
  return {
    id: trainRunId(table, { departure: departureIndex, cycle: k }),
    route: departure.route,
    kind: route.kind,
    positionM,
    speedMps: Math.abs(phase.speedMps + phase.acceleration * dt),
    centre: trainPoint(rail, route, positionM),
    cars,
    occupied,
    next:
      route.stops.find((s) => age < s.arrivalS + serviceDwellS(route.kind))?.name ??
      (route.terminal !== undefined && !reverse ? 'Terminal' : 'Exit'),
  };
}

export function trainPositionAt(route: TrainRoute, ageS: number) {
  const age = Math.max(0, Math.min(route.durationS, ageS));
  let low = 0,
    high = route.phases.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const p = route.phases[mid]!;
    if (age >= p.timeS + p.durationS) low = mid + 1;
    else high = mid;
  }
  const phase = route.phases[low]!;
  const dt = age - phase.timeS;
  return {
    positionM: phase.positionM + phase.speedMps * dt + 0.5 * phase.acceleration * dt * dt,
    speedMps: Math.abs(phase.speedMps + phase.acceleration * dt),
  };
}

export interface PlatformDeparture {
  route: number;
  kind: TrainKind;
  arrivalS: number;
  departureS: number;
  /** Heading of the train standing at the platform, radians in the local frame. */
  heading: number;
  /** Seconds behind the timetable; absent where the timetable is all there is. */
  lateS?: number;
}

/** The next `count` departures from a platform after `timeS`: a train standing at it counts
 * until it leaves. Read-only: the timetable repeats every `periodS` in both directions. With
 * `runs` (TASK-454, `table` then being theirs), trains under way or waiting outside call when
 * they are expected to; the rest as planned. */
export function platformDepartures(
  rail: RailGraph,
  table: TrainTimetable,
  platform: string,
  timeS: number,
  count = 3,
  runs?: readonly TrainStatus[],
): PlatformDeparture[] {
  const found: PlatformDeparture[] = [];
  const live = new Map(runs?.map((run) => [`${run.departure}/${run.cycle}`, run]));
  for (const [index, departure] of table.departures.entries()) {
    const route = table.routes[departure.route]!;
    for (const [stopIndex, stop] of route.stops.entries()) {
      if (stop.platform !== platform) continue;
      const first = departure.timeS + stop.arrivalS + serviceDwellS(route.kind);
      const cycle = Math.floor((timeS - first) / table.periodS) + 1;
      const returning = route.turnaroundS !== undefined && stop.arrivalS > route.turnaroundS;
      const heading = trainPoint(rail, route, stop.positionM).heading + (returning ? Math.PI : 0);
      for (let k = cycle; k < cycle + count; k++)
        if (!live.has(`${index}/${k}`))
          found.push({
            route: departure.route,
            kind: route.kind,
            arrivalS: first - serviceDwellS(route.kind) + k * table.periodS,
            departureS: first + k * table.periodS,
            heading,
            ...(runs && { lateS: 0 }),
          });
      for (const run of runs ?? []) {
        const call =
          run.departure === index ? run.calls.find((c) => c.stop === stopIndex) : undefined;
        if (call && call.departureS > timeS)
          found.push({
            route: departure.route,
            kind: route.kind,
            arrivalS: call.arrivalS,
            departureS: call.departureS,
            heading,
            lateS: call.departureS - call.plannedS - serviceDwellS(route.kind),
          });
      }
    }
  }
  return found.sort((a, b) => a.departureS - b.departureS || a.route - b.route).slice(0, count);
}

export interface StationArrival {
  platform: string;
  route: number;
  kind: TrainKind;
  /** When the train comes to a stand at the platform. */
  arrivalS: number;
  /** The train's middle while it stands there. */
  middle: Vec2;
  /** The standing train's body from end to end, sampled every 5 m. */
  body: Vec2[];
}

/** Every platform stop with its arrival in `[fromS, toS)`, by time then platform. Read-only. */
export function stationArrivals(
  rail: RailGraph,
  table: TrainTimetable,
  fromS: number,
  toS: number,
): StationArrival[] {
  const found: StationArrival[] = [];
  for (const departure of table.departures) {
    const route = table.routes[departure.route]!;
    for (const stop of route.stops) {
      const base = departure.timeS + stop.arrivalS,
        middle = trainPoint(rail, route, stop.positionM),
        half = trainDefaults[route.kind].lengthM / 2,
        steps = Math.ceil((2 * half) / 5);
      const body = Array.from({ length: steps + 1 }, (_, i) => {
        const p = trainPoint(rail, route, stop.positionM - half + (2 * half * i) / steps);
        return { x: p.x, y: p.y };
      });
      for (let k = Math.ceil((fromS - base) / table.periodS); base + k * table.periodS < toS; k++)
        found.push({
          platform: stop.platform,
          route: departure.route,
          kind: route.kind,
          arrivalS: base + k * table.periodS,
          middle: { x: middle.x, y: middle.y },
          body,
        });
    }
  }
  return found.sort(
    (a, b) =>
      a.arrivalS - b.arrivalS ||
      (a.platform < b.platform ? -1 : a.platform > b.platform ? 1 : a.route - b.route),
  );
}

export function trainCensus(rail: RailGraph, table = trainTimetable(rail)) {
  const rate = (route: number) =>
    (table.departures.filter((d) => d.route === route).length * 3600) / table.periodS;
  return {
    hash: table.hash,
    periodS: table.periodS,
    routes: table.routes.map((r, i) => ({
      id: r.id,
      from: rail.nodes[r.from]!.id,
      to: rail.nodes[r.to]!.id,
      kind: r.kind,
      terminal: r.terminal === undefined ? undefined : rail.nodes[r.terminal]!.id,
      sections: r.sections.map((s) => rail.tracks[s.track]!.id),
      perHour: rate(i),
      stops: r.stops.map((s) => s.platform),
      departures: table.departures
        .filter((d) => d.route === i)
        .map((d) => ({ offsetS: d.timeS, waitS: d.timeS - d.requestedS })),
    })),
    perHour: Object.fromEntries(
      (['sbahn', 'mainline'] as const).map((kind) => [
        kind,
        table.routes.reduce((sum, r, i) => sum + (r.kind === kind ? rate(i) : 0), 0),
      ]),
    ),
    stopsPerHour: table.routes.reduce((sum, r, i) => sum + r.stops.length * rate(i), 0),
    usedSections: rail.tracks.length - table.unused.length,
    unusedSections: table.unused,
    crossings: rail.crossings
      .filter((c) => rail.tracks[c.track]!.kind !== 'tram')
      .map((c) => {
        let perHour = 0,
          occupiedSPerHour = 0;
        table.routes.forEach((r, i) => {
          const s = r.sections.find((s) => s.track === c.track);
          if (!s) return;
          const at = s.startM + (s.forward ? c.trackM : rail.tracks[c.track]!.lengthM - c.trackM),
            half = trainDefaults[r.kind].lengthM / 2;
          const terminal = r.terminal !== undefined,
            end = r.lengthM - half;
          const events = terminal && at + half < end ? 2 : 1;
          perHour += events * rate(i);
          const occupied =
            terminal && at + half >= end
              ? r.durationS - 2 * timeAt(r, at - half)
              : events * (timeAt(r, at + half, true) - timeAt(r, at - half));
          occupiedSPerHour += occupied * rate(i);
        });
        return {
          road: c.roadId,
          track: rail.tracks[c.track]!.id,
          pos: c.pos,
          perHour,
          occupiedSPerHour,
        };
      }),
  };
}
