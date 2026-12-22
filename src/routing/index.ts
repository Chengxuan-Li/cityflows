import type { CompiledCity } from '../network';
import { vehicleClasses, type VehicleClass, type VehiclePurpose } from '../schema';
import { createCostCache, createNoiseMemo, remainingRouteCost, routeCosts } from './costs';
import {
  ACCESS_DELIVERY,
  ACCESS_YES,
  ACCESS_ZONE,
  createGraphCache,
  type RoadGraph,
} from './graph';
import { createLaneSearch } from './lane-search';
import { resolveLanes } from './lanes';
import { createPathSearch } from './search';
import { createLandmarks } from './landmarks';
import { createOverlay, type OverlayOptions } from './overlay';
import { parkingConnectorPermitted } from '../network/parking';
import { zoneReach } from '../network/zones';

export { freeFlowLinkCosts, movementPenaltyS } from './costs';
export { reachableLanes } from './lanes';

export interface RouteRequest {
  fromLane: number;
  fromPosM: number;
  toConnector: number;
  vehicleClass: VehicleClass;
  purpose?: VehiclePurpose;
  desiredSpeedFactor: number;
  noise: number;
  seed: number;
}

export interface Route {
  roads: number[];
  movements: number[];
  targetLanes: number[][];
  costS: number;
}

export type RouteFailure =
  'no_path' | 'destination_unreachable' | 'lane_infeasible' | 'class_forbidden';
export type RouteResult =
  | { ok: true; route: Route }
  | { ok: false; reason: RouteFailure }
  /** TASK-251: only with `boundS`, when no route the request can return costs less. */
  | { ok: false; reason: 'above_bound' };

export interface LinkCosts {
  roadTravelTimeS: Float64Array;
  version: number;
}

export interface RouteProvider {
  /** `boundS` (TASK-251): the caller needs the route only if it costs less. When the road
   * search's cost, a lower bound for every route the request can return, is at or above it, the
   * provider may return `above_bound` instead of resolving lanes and searching them. */
  route(compiled: CompiledCity, costs: LinkCosts, req: RouteRequest, boundS?: number): RouteResult;
  /** TASK-523 (sim speed): `route(compiled, costs, req).ok`, for a request from the start of
   * its lane (`fromPosM` 0). The answer is the lane graph's reach under the request's access
   * (every link cost is finite and positive), so a provider may keep it per graph. */
  reachable?(compiled: CompiledCity, costs: LinkCosts, req: RouteRequest): boolean;
  /** Traffic cells (phase 1): the cost of `route` from `step` on, for `req` from where the car
   * stands, under the weights this provider's routes for `req` cost (the rerouter's hysteresis);
   * `remainingRouteCost` without it. */
  remainingCost?(
    compiled: CompiledCity,
    costs: LinkCosts,
    req: RouteRequest,
    route: Route,
    step: number,
  ): number;
  /** Traffic cells (phase 1, the overlay router): brings the cell tables worked out so far for
   * `costs` to their version now, recomputing only the cells whose roads' times changed; returns
   * the cells recomputed. Without it (or before a call) tables follow the costs as routes ask. */
  customize?(compiled: CompiledCity, costs: LinkCosts): number;
  /** Traffic cells, phase 5: the overlay router's cells for `compiled` are these (each road's cell,
   * -1 searched by every query), not a partition of its own: an edited city keeps the cells of
   * the city it was edited from. */
  adoptCells?(compiled: CompiledCity, cell: Int32Array, count: number): void;
}

export interface RoutingParams {
  laneChangeDistanceM?: number;
  /** TASK-243: check each request's access filter and noise factors against their plain
   * computation and throw on a difference (the engine's `debugSkips`). */
  checkSkips?: boolean;
  /** Traffic cells (phase 1, `simParams.router: 'overlay'`): the road search runs over the cells'
   * tables (overlay.ts); routes cost the same as the plain search's without noise. */
  overlay?: OverlayOptions;
}

export function roadAccessFilter(compiled: CompiledCity, request: RouteRequest) {
  const kind = vehicleClasses.indexOf(request.vehicleClass);
  const from = compiled.lanes[request.fromLane]!.road;
  const to = compiled.lanes[compiled.connectors[request.toConnector]!.lane]!.road;
  const near = tripZones(
    zoneReach(compiled, kind),
    compiled.roads[from]!.zone[kind]!,
    compiled.roads[to]!.zone[kind]!,
  );
  return (idx: number) => {
    const road = compiled.roads[idx]!;
    const rule = road.access[kind]!;
    if (rule === 'delivery') return request.purpose === 'delivery';
    if (rule === 'destination' || rule === 'private') return near.includes(road.zone[kind]!);
    return rule === 'yes';
  };
}

/** TASK-294: the zones a trip may use, those its origin's and its destination's zones reach. */
function tripZones(reach: number[][], originZone: number, destinationZone: number) {
  const none: number[] = [];
  return [...(reach[originZone] ?? none), ...(reach[destinationZone] ?? none)];
}

/** `roadAccessFilter` read from the class graph's access and zone arrays (TASK-243). */
function graphAccessFilter(graph: RoadGraph, request: RouteRequest, from: number, to: number) {
  const { access, zone } = graph;
  const delivery = request.purpose === 'delivery';
  const near = tripZones(graph.zoneReach, zone[from]!, zone[to]!);
  return (idx: number) => {
    const rule = access[idx];
    if (rule === ACCESS_YES) return true;
    if (rule === ACCESS_ZONE) return near.includes(zone[idx]!);
    return rule === ACCESS_DELIVERY && delivery;
  };
}

/** The pairs a provider's reach caches keep per graph before they start again. */
const MAX_UNREACHABLE = 1 << 20;

export function createRouteProvider({
  laneChangeDistanceM = 30,
  checkSkips = false,
  overlay: overlayOptions,
}: RoutingParams = {}): RouteProvider {
  const overlay = overlayOptions && createOverlay(overlayOptions);
  const graphFor = createGraphCache();
  const costsFor = createCostCache();
  const searchLanes = createLaneSearch(laneChangeDistanceM);
  const shortestPath = createPathSearch();
  const noise = createNoiseMemo();
  const boundsFor = createLandmarks();
  /** By destination road (times two, plus one for a delivery), the origin roads with no path. A
   * graph belongs to one compiled city and version: an edit, a walk detail or disruptions patch
   * makes a new one, so what an edit closed is never kept for the city that reopens it. */
  const unreachableBy = new WeakMap<RoadGraph, { size: number; to: Map<number, Set<number>> }>();
  /** TASK-523: why there is no route is worked out only when asked. Most failures are parking
   * choices trying entries they cannot reach, which read only `ok`; the search over every road
   * took half the Lübeck region's simulation time at its own demand. */
  function noRoadPath(compiled: CompiledCity, from: number, to: number): RouteResult {
    const unrestricted = graphFor(compiled, null);
    const roadCount = compiled.roads.length;
    let reason: RouteFailure | undefined;
    return {
      ok: false,
      get reason() {
        return (reason ??= shortestPath(roadCount, from, to, 0, (road, relax) => {
          const end = unrestricted.edgeStart[road + 1]!;
          for (let edge = unrestricted.edgeStart[road]!; edge < end; edge++)
            relax(unrestricted.edgeTo[edge]!, 1);
        })
          ? 'class_forbidden'
          : 'no_path');
      },
    };
  }
  /** By graph, then by destination connector (times two, plus one for a delivery): whether a
   * route exists from the start of each lane asked. */
  const reachBy = new WeakMap<RoadGraph, { size: number; to: Map<number, Map<number, boolean>> }>();
  const provider: RouteProvider = {
    reachable(compiled, costs, request) {
      if (request.fromPosM !== 0) return provider.route(compiled, costs, request).ok;
      const graph = graphFor(compiled, request.vehicleClass);
      let reach = reachBy.get(graph);
      if (!reach) reachBy.set(graph, (reach = { size: 0, to: new Map() }));
      const key = request.toConnector * 2 + (request.purpose === 'delivery' ? 1 : 0);
      let froms = reach.to.get(key);
      const known = froms?.get(request.fromLane);
      if (known !== undefined) return known;
      const ok = provider.route(compiled, costs, request).ok;
      // A cache: emptied when large, it changes no answer.
      if (reach.size >= MAX_UNREACHABLE) {
        reach.to.clear();
        reach.size = 0;
        froms = undefined;
      }
      if (!froms) reach.to.set(key, (froms = new Map()));
      froms.set(request.fromLane, ok);
      reach.size++;
      return ok;
    },
    route(compiled, costs, request, boundS) {
      const destination = compiled.connectors[request.toConnector];
      if (!destination || destination.direction === 'out') {
        return { ok: false, reason: 'destination_unreachable' };
      }
      if (
        !parkingConnectorPermitted(
          compiled,
          destination.idx,
          request.vehicleClass,
          request.purpose,
          'in',
        )
      )
        return { ok: false, reason: 'class_forbidden' };
      const graph = graphFor(compiled, request.vehicleClass);
      if (!graph.allowed[request.fromLane] || !graph.allowed[destination.lane]) {
        return { ok: false, reason: 'class_forbidden' };
      }
      const from = compiled.lanes[request.fromLane]!.road;
      const to = compiled.lanes[destination.lane]!.road;
      const fast = graphAccessFilter(graph, request, from, to);
      const plain = checkSkips ? roadAccessFilter(compiled, request) : null;
      const permits = plain
        ? (idx: number) => {
            if (fast(idx) !== plain(idx))
              throw new Error(`Access filter differs on road ${idx} for ${request.vehicleClass}`);
            return plain(idx);
          }
        : fast;
      if (!permits(from) || !permits(to)) return { ok: false, reason: 'class_forbidden' };
      // TASK-523 (sim speed): whether any road path exists depends only on the graph and the
      // access filter (every link cost is finite and positive), and the filter only on the two
      // roads' zones and whether the trip delivers. A pair found unreachable is not searched
      // again: a car searching for parking asked the same entries every second, each search
      // running through the whole network (steps of 0.3 to 1.3 s on the Lübeck region).
      let unreachable = unreachableBy.get(graph);
      if (!unreachable) unreachableBy.set(graph, (unreachable = { size: 0, to: new Map() }));
      const toKey = to * 2 + (request.purpose === 'delivery' ? 1 : 0);
      if (unreachable.to.get(toKey)?.has(from)) return noRoadPath(compiled, from, to);
      const linkCosts = costsFor(costs);
      const cells = overlay?.begin(
        compiled,
        graph,
        request,
        from,
        to,
        tripZones(graph.zoneReach, graph.zone[from]!, graph.zone[to]!),
        costs,
        linkCosts.roadTravelTimeS,
      );
      const weights = routeCosts(compiled, linkCosts, request, noise, checkSkips, cells);
      const { edgeStart, edgeTo, edgePenalty } = graph;
      // TASK-523: A* towards `to` (landmarks.ts); a noise factor is never below 1 - |noise|.
      const least = 1 - Math.abs(request.noise);
      const times = linkCosts.roadTravelTimeS;
      const toward = boundsFor(compiled, graph, costs, times, to, least);
      // Traffic cells: the overlay's search, backward and an A* towards `from` on the landmarks'
      // bounds from it; it bounds the lane search too.
      const overlaid = cells?.tables
        ? overlay!.search(cells, graph, from, to, weights, permits, boundS, {
            from: boundsFor(compiled, graph, costs, times, from, least, true),
            to: toward,
          })
        : undefined;
      const estimate = overlaid?.estimate ?? toward;
      const path = overlaid
        ? overlaid.path
        : shortestPath(
            compiled.roads.length,
            from,
            to,
            weights.originCost,
            (road, relax) => {
              for (let edge = edgeStart[road]!, end = edgeStart[road + 1]!; edge < end; edge++) {
                const next = edgeTo[edge]!;
                if (permits(next)) relax(next, weights.transition(next, edgePenalty[edge]!));
              }
            },
            estimate,
            // A path at or above the caller's bound is not wanted (TASK-251): the search leaves
            // those ways out, and says so when it finds none below.
            boundS,
          );
      if (!path && (overlaid ? overlaid.aboveBound : shortestPath.pruned()))
        return { ok: false, reason: 'above_bound' };
      if (!path) {
        // A cache: emptied when large, it changes no answer.
        if (unreachable.size >= MAX_UNREACHABLE) {
          unreachable.to.clear();
          unreachable.size = 0;
        }
        let froms = unreachable.to.get(toKey);
        if (!froms) unreachable.to.set(toKey, (froms = new Set()));
        froms.add(from);
        unreachable.size++;
        return noRoadPath(compiled, from, to);
      }

      // Every lane-search edge pays its road's cheapest movement or a dearer one, plus lane
      // changes, with the same weights and the same additions: never less than the road search.
      if (boundS !== undefined && path.costS >= boundS) return { ok: false, reason: 'above_bound' };

      const roads = path.nodes;
      const lanes = resolveLanes(compiled, graph, roads, request, destination, laneChangeDistanceM);
      // The road search is a lower bound. It is exact only when the chosen chain needs
      // no lane changes and uses the cheapest movements; otherwise search arrival lanes
      // so each expansion pays for the changes it can actually make on that road.
      if (lanes) {
        let entry = request.fromLane;
        let exactCost = weights.originCost;
        let unchanged = true;
        for (const idx of lanes.movements) {
          const movement = compiled.movements[idx]!;
          unchanged &&= entry === movement.fromLane;
          entry = movement.toLane;
          exactCost += weights.transition(compiled.lanes[entry]!.road, graph.penalties[idx]!);
        }
        if (unchanged && entry === destination.lane && exactCost === path.costS)
          return { ok: true, route: { roads, ...lanes, costS: path.costS } };
      }

      const route = searchLanes(compiled, graph, weights, request, destination, permits, estimate);
      if (checkSkips && route && route.costS < path.costS)
        throw new Error(
          `Lane search costs ${route.costS} s, below its road search's ${path.costS} s`,
        );
      if (route) return { ok: true, route };
      const withoutAccess = searchLanes(
        compiled,
        graphFor(compiled, null),
        weights,
        request,
        destination,
        () => true,
      );
      return { ok: false, reason: withoutAccess ? 'class_forbidden' : 'lane_infeasible' };
    },
  };
  if (overlay) {
    provider.customize = (compiled, costs) =>
      overlay.customize(compiled, costs, costsFor(costs).roadTravelTimeS);
    provider.adoptCells = (compiled, cell, count) => overlay.adoptCells(compiled, cell, count);
    provider.remainingCost = (compiled, costs, request, route, step) => {
      const graph = graphFor(compiled, request.vehicleClass);
      const from = compiled.lanes[request.fromLane]!.road;
      const to = compiled.lanes[compiled.connectors[request.toConnector]!.lane]!.road;
      const cells = overlay.begin(
        compiled,
        graph,
        request,
        from,
        to,
        tripZones(graph.zoneReach, graph.zone[from]!, graph.zone[to]!),
        costs,
        costsFor(costs).roadTravelTimeS,
      );
      const weights = routeCosts(compiled, costs, request, undefined, false, cells);
      return remainingRouteCost(compiled, costs, request, route, step, weights);
    };
  }
  return provider;
}

/** Traffic cells (phase 1): the provider with the overlay router (`simParams.router: 'overlay'`). */
export function createOverlayRouteProvider(params: RoutingParams = {}): RouteProvider {
  return createRouteProvider({ ...params, overlay: params.overlay ?? {} });
}
export * from './walk';
