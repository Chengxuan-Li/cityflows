import { MinHeap } from '../geo/heap';
import type { CompiledCity } from '../network';
import { ACCESS_YES, ACCESS_ZONE, createGraphCache } from '../routing/graph';
import type { TripRequest } from '../schema';
import type { CellsCalibration } from '../sim/cells';
import { MESO_SPACING_M } from '../sim/meso';
import type { CapturedTrip } from './build';
import type { CoreObserver } from './core-run';

/**
 * Large regions (docs/decisions/2026-12-20-large-regions-plan.md, "The pilot's traffic"): the
 * routes of a region's trips worked out offline, without today's engine, for the core the tiled
 * page plays (`core.ts`). A road-level least-time search per origin road to all its trips'
 * destination roads (one tree a road, stopped once every destination is settled), on the car
 * class's road graph with its movements' penalties (`routing/graph.ts`), then a few congestion
 * passes: the core runner runs the morning, each cell's time against free flow (its records' wait
 * to enter included) moves its roads' weights by the method of successive averages, and a share of
 * the trips, the same whatever the batching, takes a new route. Not the engine's routes: no lanes,
 * parking choice, noise or rerouting en route.
 */

/** A road of a zone (access `destination` or `private`) costs this much more to enter from a road
 * outside it, so a route goes in only to start or end there. */
export const ZONE_ENTRY_S = 120;

/** The car graph a search reads, as plain arrays (shared between workers). */
export interface RoadNet {
  roadCount: number;
  edgeStart: Int32Array;
  edgeTo: Int32Array;
  edgePenaltyS: Float64Array;
  /** 1 where cars may drive (access `yes`, or a zone's road), 0 elsewhere. */
  open: Uint8Array;
  /** 1 on a zone's road. */
  zone: Uint8Array;
}

export function roadNet(compiled: CompiledCity): RoadNet {
  const graph = createGraphCache()(compiled, 'car');
  return {
    roadCount: compiled.roads.length,
    edgeStart: graph.edgeStart,
    edgeTo: graph.edgeTo,
    edgePenaltyS: graph.edgePenalty,
    open: Uint8Array.from(graph.access, (a) => Number(a === ACCESS_YES || a === ACCESS_ZONE)),
    zone: Uint8Array.from(graph.access, (a) => Number(a === ACCESS_ZONE)),
  };
}

/**
 * A search on `net`: from road `origin` (driven from its start), the least-cost route to each
 * road of `targets` (driven to its end), `weightS` a road's cost to drive it whole. Routes as road
 * lists, origin first; null where none. Ties fall to the lower road index (`MinHeap`), so a route
 * depends only on its inputs.
 */
export function createTreeRouter(net: RoadNet) {
  const { roadCount, edgeStart, edgeTo, edgePenaltyS, open, zone } = net;
  const dist = new Float64Array(roadCount).fill(Infinity);
  const parent = new Int32Array(roadCount).fill(-1);
  const wanted = new Uint8Array(roadCount);
  let touched = new Int32Array(1024);
  const heap = new MinHeap();
  return (origin: number, targets: ArrayLike<number>, weightS: Float64Array) => {
    let count = 0;
    let pending = 0;
    const touch = (r: number) => {
      if (count === touched.length) {
        const grown = new Int32Array(count * 2);
        grown.set(touched);
        touched = grown;
      }
      touched[count++] = r;
    };
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i]!;
      if (!wanted[t] && t !== origin) {
        wanted[t] = 1;
        pending++;
      }
    }
    dist[origin] = 0;
    touch(origin);
    heap.clear();
    heap.push(origin, 0);
    while (pending > 0 && heap.length) {
      const cost = heap.peekCost();
      const r = heap.pop()!;
      if (cost > dist[r]!) continue;
      if (wanted[r] === 1) {
        wanted[r] = 2;
        pending--;
      }
      for (let e = edgeStart[r]!, end = edgeStart[r + 1]!; e < end; e++) {
        const s = edgeTo[e]!;
        if (!open[s]) continue;
        const c = cost + edgePenaltyS[e]! + weightS[s]! + (zone[s] && !zone[r] ? ZONE_ENTRY_S : 0);
        if (c < dist[s]!) {
          if (dist[s] === Infinity) touch(s);
          dist[s] = c;
          parent[s] = r;
          heap.push(s, c);
        }
      }
    }
    const routes = Array.from(targets, (t) => {
      if (t === origin) return Int32Array.of(origin);
      if (dist[t] === Infinity) return null;
      let n = 1;
      for (let r = t; r !== origin; r = parent[r]!) n++;
      const route = new Int32Array(n);
      for (let r = t, k = n - 1; k >= 0; r = parent[r]!, k--) route[k] = r;
      return route;
    });
    for (let i = 0; i < count; i++) {
      const r = touched[i]!;
      dist[r] = Infinity;
      parent[r] = -1;
    }
    for (let i = 0; i < targets.length; i++) wanted[targets[i]!] = 0;
    return routes;
  };
}

export type TreeRouter = ReturnType<typeof createTreeRouter>;

/**
 * Routes a batch of trips sorted by origin road: one search for each run of the same origin.
 * Flat: trip `k`'s roads are `roads[offsets[k]]` to `roads[offsets[k + 1] - 1]`, none where it
 * has no route.
 */
export function routeBatch(
  router: TreeRouter,
  origins: Int32Array,
  destinations: Int32Array,
  weightS: Float64Array,
) {
  const n = origins.length;
  const found: (Int32Array | null)[] = new Array(n);
  for (let a = 0; a < n;) {
    let b = a + 1;
    while (b < n && origins[b] === origins[a]) b++;
    const routes = router(origins[a]!, destinations.subarray(a, b), weightS);
    for (let k = a; k < b; k++) found[k] = routes[k - a]!;
    a = b;
  }
  const offsets = new Uint32Array(n + 1);
  found.forEach((route, k) => (offsets[k + 1] = offsets[k]! + (route?.length ?? 0)));
  const roads = new Int32Array(offsets[n]!);
  found.forEach((route, k) => route && roads.set(route, offsets[k]!));
  return { offsets, roads };
}

function fnv(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/**
 * Where each car trip starts and ends: a connector that lets cars out at its origin and one that
 * lets them in at its destination, on roads cars may drive, picked by the trip's id among the
 * place's own, its parking facilities' and those of the public facilities (no garages) within
 * `parkingRadiusM` of it (`sim/parking.ts` starts a home's cars in such places, so a block's cars
 * do not all leave by one road); the road and the share along it. Trips with no such connector at
 * either end are left out.
 */
export function tripEnds(
  compiled: CompiledCity,
  net: RoadNet,
  trips: readonly TripRequest[],
  parkingRadiusM = 400,
) {
  const { lanes, connectors, places, index, parking } = compiled;
  const bucketM = parkingRadiusM;
  const buckets = new Map<string, number[]>();
  const own = new Map<number, number[]>();
  parking.forEach((f, k) => {
    if (f.place !== undefined && f.place >= 0) {
      const list = own.get(f.place);
      if (list) list.push(k);
      else own.set(f.place, [k]);
    }
    if (f.access !== 'public' || f.kind === 'garage') return;
    const key = `${Math.floor(f.centroid.x / bucketM)}:${Math.floor(f.centroid.y / bucketM)}`;
    const list = buckets.get(key);
    if (list) list.push(k);
    else buckets.set(key, [k]);
  });
  const candidates = new Map<string, number[]>();
  const listOf = (idx: number, way: 'connectorsOut' | 'connectorsIn') => {
    const key = `${idx}:${way}`;
    let list = candidates.get(key);
    if (list) return list;
    const place = places[idx]!;
    const facilities = new Set(own.get(idx) ?? []);
    const { x, y } = place.centroid;
    const bx = Math.floor(x / bucketM);
    const by = Math.floor(y / bucketM);
    for (let i = bx - 1; i <= bx + 1; i++)
      for (let j = by - 1; j <= by + 1; j++)
        for (const k of buckets.get(`${i}:${j}`) ?? []) {
          const c = parking[k]!.centroid;
          if (Math.hypot(c.x - x, c.y - y) <= parkingRadiusM) facilities.add(k);
        }
    list = [
      ...place[way],
      ...[...facilities].sort((a, b) => a - b).flatMap((k) => parking[k]![way]),
    ];
    list = [...new Set(list)].filter((c) => net.open[lanes[connectors[c]!.lane]!.road]);
    candidates.set(key, list);
    return list;
  };
  const end = (placeId: string, way: 'connectorsOut' | 'connectorsIn', key: number) => {
    const idx = index.place.get(placeId);
    // A gateway is its own way in and out.
    const usable =
      idx === undefined
        ? []
        : places[idx]!.kind === 'gateway'
          ? places[idx]![way].filter((c) => net.open[lanes[connectors[c]!.lane]!.road])
          : listOf(idx, way);
    if (!usable.length) return null;
    const c = connectors[usable[key % usable.length]!]!;
    const lane = lanes[c.lane]!;
    return {
      road: lane.road,
      frac: lane.lengthM > 0 ? Math.min(1, Math.max(0, c.positionM / lane.lengthM)) : 0,
    };
  };
  const kept: number[] = [];
  const origin: number[] = [];
  const startFrac: number[] = [];
  const destination: number[] = [];
  const endFrac: number[] = [];
  trips.forEach((trip, i) => {
    if (trip.mode !== 'car') return;
    const key = fnv(trip.id);
    const from = end(trip.originPlaceId, 'connectorsOut', key);
    const to = end(trip.destinationPlaceId, 'connectorsIn', key >>> 8);
    if (!from || !to) return;
    kept.push(i);
    origin.push(from.road);
    startFrac.push(from.frac);
    destination.push(to.road);
    endFrac.push(to.frac);
  });
  return {
    trip: Int32Array.from(kept),
    origin: Int32Array.from(origin),
    startFrac: Float64Array.from(startFrac),
    destination: Int32Array.from(destination),
    endFrac: Float64Array.from(endFrac),
  };
}

/** Whether trip `k` takes a new route in pass `pass` (a share `share` of them, by a hash of the
 * two alone, so the same trips whatever the batching). */
export function reroutes(k: number, pass: number, share: number) {
  let h = Math.imul(k ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(pass + 1, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296 < share;
}

/** What a run measured: each cell's time against free flow (its records' time from asking to
 * enter to being due at their exit, over their roads' free-flow time), and each exit road's wait
 * (its records' time in its FIFO, and how many left by it). */
export function cellTimes(cellCount: number, roadCount: number) {
  const actualS = new Float64Array(cellCount);
  const freeS = new Float64Array(cellCount);
  const exitWaitS = new Float64Array(roadCount);
  const exitCount = new Float64Array(roadCount);
  const observer: CoreObserver = {
    cellLeft(cell, exit, sinceS, dueS, outS, freeFlowS) {
      actualS[cell]! += dueS - sinceS;
      freeS[cell]! += freeFlowS;
      exitWaitS[exit]! += outS - dueS;
      exitCount[exit]!++;
    },
  };
  return { observer, actualS, freeS, exitWaitS, exitCount };
}

export type CellTimes = ReturnType<typeof cellTimes>;

/**
 * The method of successive averages, pass `pass` (1 the first after the free-flow routes) moving
 * each value `1 / (pass + 1)` of the way to what the run measured: each cell's factor, where the
 * run measured at least `minFreeS` of free-flow time in it, and each exit road's wait (none where
 * no record left by it).
 */
export function averageCosts(
  factor: Float64Array,
  delayS: Float64Array,
  times: CellTimes,
  pass: number,
  minFreeS = 60,
) {
  const step = 1 / (pass + 1);
  const { actualS, freeS, exitWaitS, exitCount } = times;
  return {
    factor: Float64Array.from(factor, (f, c) =>
      freeS[c]! >= minFreeS ? f + (actualS[c]! / freeS[c]! - f) * step : f,
    ),
    delayS: Float64Array.from(delayS, (d, r) => {
      const measured = exitCount[r]! > 0 ? exitWaitS[r]! / exitCount[r]! : 0;
      return d + (measured - d) * step;
    }),
  };
}

/** Each road's weight: its free-flow time, times its cell's factor on a road of the cell tier
 * (the corridor and the roads by an airside drive at free flow in the runner), plus its wait as a
 * cell's exit. */
export function roadWeights(
  freeFlowS: Float64Array,
  cellOfRoad: Int32Array,
  byAirside: Uint8Array,
  factor: Float64Array,
  delayS?: Float64Array,
) {
  return Float64Array.from(freeFlowS, (ff, r) => {
    const c = cellOfRoad[r]!;
    return (c >= 0 && !byAirside[r] ? ff * factor[c]! : ff) + (delayS?.[r] ?? 0);
  });
}

/** The core's trips from the routed ones: departing at their scheduled time (from `startS` at
 * the earliest), in core order (by departure, then source). */
export function routedTrips(
  trips: readonly TripRequest[],
  ends: ReturnType<typeof tripEnds>,
  routes: readonly (Int32Array | null)[],
  startS: number,
): CapturedTrip[] {
  const out: CapturedTrip[] = [];
  ends.trip.forEach((source, k) => {
    const roads = routes[k];
    if (!roads) return;
    const departS = trips[source]!.departS;
    out.push({
      source,
      departS,
      startS: Math.max(startS, departS),
      startFrac: ends.startFrac[k]!,
      endFrac: ends.endFrac[k]!,
      roads,
    });
  });
  return out.sort((a, b) => a.startS - b.startS || a.source - b.source);
}

/** What a calibration is transferred from or to: each cell's lane metres, each road's class (an
 * index of `ROAD_CLASSES`), lanes and whether a signal stands at its end. */
export interface CellsShape {
  laneM: Float64Array;
  roadClass: Uint8Array;
  roadLanes: Uint8Array;
  roadSignal: Uint8Array;
}

const median = (values: number[]) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)]!;
};

/**
 * A place without its own fit (bench/cells-fit.ts needs reference runs of the engine) borrows
 * another's, by the cells' and roads' kind rather than by cell. `g`: every fitted table's points
 * pooled by accumulation as a share of the cell's storage (lane metres / 7.5), in `bins` groups of
 * equal count, the median share and `g` of each (made non-decreasing), then the source's generic
 * curve past the last at 1.5 to 8 times its share; each target cell's table is that curve at its
 * own storage. Discharge: the median of the source's fitted roads, veh/h a lane, by road class and
 * whether a signal stands at the road's end, times the target road's lanes (the source's generic
 * rate a lane where a class has none).
 */
export function transferCalibration(
  calibration: CellsCalibration,
  source: CellsShape,
  target: CellsShape,
  laneKm: number,
  bins = 8,
): CellsCalibration {
  const storage = (laneM: number) => Math.max(1, laneM / MESO_SPACING_M);
  const points: [number, number][] = [];
  for (const [cell, [n, g]] of Object.entries(calibration.g)) {
    const full = storage(source.laneM[Number(cell)]!);
    n.forEach((v, k) => points.push([v / full, g[k]!]));
  }
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const shares: number[] = [];
  const values: number[] = [];
  for (let b = 0; b < bins && points.length; b++) {
    const group = points.slice(
      Math.floor((b * points.length) / bins),
      Math.floor(((b + 1) * points.length) / bins),
    );
    if (!group.length) continue;
    shares.push(median(group.map(([s]) => s)));
    values.push(Math.max(values.at(-1) ?? 0, median(group.map(([, g]) => g))));
  }
  const { g0, a, b } = calibration.generic;
  const last = shares.at(-1) ?? 0.01;
  for (const k of [1.5, 2, 3, 5, 8]) {
    shares.push(last * k);
    values.push(Math.max(values.at(-1) ?? g0, g0 * (1 + a * (last * k) ** b)));
  }
  const g: CellsCalibration['g'] = {};
  target.laneM.forEach((laneM, c) => {
    const full = storage(laneM);
    g[String(c)] = [shares.map((s) => s * full), values.slice()];
  });
  const fitted = calibration.discharge;
  if (!fitted) throw new Error('The source calibration has no discharge to transfer');
  const perLane = new Map<number, number[]>();
  fitted.roads.forEach((r, i) => {
    const key = source.roadClass[r]! * 2 + source.roadSignal[r]!;
    const list = perLane.get(key);
    const v = fitted.vph[i]! / Math.max(1, source.roadLanes[r]!);
    if (list) list.push(v);
    else perLane.set(key, [v]);
  });
  const rate = new Map([...perLane].map(([key, list]) => [key, median(list)]));
  const roads = Array.from(target.roadClass, (_, r) => r);
  return {
    laneKm,
    cells: target.laneM.length,
    roads: target.roadClass.length,
    generic: calibration.generic,
    g,
    discharge: {
      generic: fitted.generic,
      roads,
      vph: roads.map((r) => {
        const signal = target.roadSignal[r]!;
        const v = rate.get(target.roadClass[r]! * 2 + signal) ?? fitted.generic[signal ? 0 : 1];
        return v * Math.max(1, target.roadLanes[r]!);
      }),
    },
  };
}
