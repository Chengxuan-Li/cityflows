import type { CompiledCity } from '../network';
import type { RoadLevelGraph } from '../network/cell-archive';
import { isLaneDrop } from '../network/lane-drop';
import type { VehicleClass } from '../schema';
import { vehicleClasses } from '../schema';
import { movementPenaltyS } from './costs';
import { zoneReach } from '../network/zones';
import { roadBasis } from '../network/road-basis';

/** A road's access rule for the graph's class, as a code (TASK-243: read per edge). */
export const ACCESS_NO = 0;
export const ACCESS_YES = 1;
export const ACCESS_DELIVERY = 2;
/** `destination` or `private`: allowed in the origin's or the destination's zone. */
export const ACCESS_ZONE = 3;

export interface RoadGraph {
  /** Road edges in compressed rows (TASK-243): road `r`'s edges are `edgeStart[r]` to
   * `edgeStart[r + 1]`, in the order the movements first join the two roads; each edge keeps
   * the cheapest penalty among those movements. */
  edgeStart: Int32Array;
  edgeTo: Int32Array;
  edgePenalty: Float64Array;
  outgoing: number[][];
  allowed: boolean[];
  penalties: Float64Array;
  /** Each movement's landing lane. */
  toLane: Int32Array;
  /** Per road, the class's access code and zone (`road.access[class]`, `road.zone[class]`);
   * all `ACCESS_YES` and -1 for the unrestricted graph. */
  access: Uint8Array;
  zone: Int32Array;
  /** `zoneReach(compiled, class)` (TASK-294); empty for the unrestricted graph. */
  zoneReach: number[][];
}

const accessCodes = { no: ACCESS_NO, yes: ACCESS_YES, delivery: ACCESS_DELIVERY } as const;

function buildGraph(compiled: CompiledCity, vehicleClass: VehicleClass | null): RoadGraph {
  const classIndex = vehicleClass === null ? -1 : vehicleClasses.indexOf(vehicleClass);
  const allowed = compiled.lanes.map(
    (lane) =>
      vehicleClass === null ||
      (lane.allowed.includes(vehicleClass) &&
        compiled.roads[lane.road]!.access[classIndex] !== 'no'),
  );
  const outgoing = compiled.lanes.map((): number[] => []);
  const penalties = new Float64Array(compiled.movements.length);
  const neighbors = compiled.roads.map(() => new Map<number, number>());
  let edgeCount = 0;
  for (const movement of compiled.movements) {
    if (
      movement.neverGreen ||
      !allowed[movement.fromLane] ||
      !allowed[movement.toLane] ||
      isLaneDrop(compiled, movement)
    )
      continue;
    const from = compiled.lanes[movement.fromLane]!.road;
    const to = compiled.lanes[movement.toLane]!.road;
    const penaltyS = movementPenaltyS(compiled, movement);
    penalties[movement.idx] = penaltyS;
    outgoing[movement.fromLane]!.push(movement.idx);
    const edges = neighbors[from]!;
    const existing = edges.get(to);
    if (existing === undefined) edgeCount++;
    if (existing === undefined || penaltyS < existing) edges.set(to, penaltyS);
  }
  const edgeStart = new Int32Array(compiled.roads.length + 1);
  const edgeTo = new Int32Array(edgeCount);
  const edgePenalty = new Float64Array(edgeCount);
  let edge = 0;
  neighbors.forEach((edges, road) => {
    edgeStart[road] = edge;
    for (const [to, penaltyS] of edges) {
      edgeTo[edge] = to;
      edgePenalty[edge++] = penaltyS;
    }
  });
  edgeStart[compiled.roads.length] = edge;
  const access = new Uint8Array(compiled.roads.length).fill(ACCESS_YES);
  const zone = new Int32Array(compiled.roads.length).fill(-1);
  if (classIndex !== -1)
    for (const road of compiled.roads) {
      const rule = road.access[classIndex]!;
      access[road.idx] =
        rule === 'destination' || rule === 'private' ? ACCESS_ZONE : accessCodes[rule];
      zone[road.idx] = road.zone[classIndex]!;
    }
  const toLane = Int32Array.from(compiled.movements, (movement) => movement.toLane);
  return {
    edgeStart,
    edgeTo,
    edgePenalty,
    outgoing,
    allowed,
    penalties,
    toLane,
    access,
    zone,
    zoneReach: classIndex === -1 ? [] : zoneReach(compiled, classIndex),
  };
}

export function createGraphCache() {
  const cache = new WeakMap<
    CompiledCity,
    { version: number; graphs: Map<VehicleClass | null, RoadGraph> }
  >();
  return (city: CompiledCity, vehicleClass: VehicleClass | null): RoadGraph => {
    // TASK-523: by the road basis: a moved walk detail keeps the graphs.
    const compiled = roadBasis(city);
    let entry = cache.get(compiled);
    if (entry?.version !== compiled.version) {
      entry = { version: compiled.version, graphs: new Map() };
      cache.set(compiled, entry);
    }
    let graph = entry.graphs.get(vehicleClass);
    if (!graph) {
      graph = buildGraph(compiled, vehicleClass);
      entry.graphs.set(vehicleClass, graph);
    }
    return graph;
  };
}

/** Traffic cells, phase 4: the road-level graph a cell archive's index keeps
 * (`network/cell-archive.ts`), for the cell tier and the overlay without the lanes: each road's
 * ends, length, free-flow time, lanes and saturation flow (1,800 veh/h a lane, `sim/meso.ts`), and
 * the unrestricted graph's road edges with their cheapest movement penalties. */
export function roadLevelGraph(compiled: CompiledCity): RoadLevelGraph {
  const { edgeStart, edgeTo, edgePenalty } = buildGraph(compiled, null);
  const { roads } = compiled;
  return {
    from: Int32Array.from(roads, (road) => road.from),
    to: Int32Array.from(roads, (road) => road.to),
    lengthM: Float64Array.from(roads, (road) => road.lengthM),
    freeFlowS: Float64Array.from(roads, (road) => road.lengthM / road.speedLimitMps),
    lanes: Int32Array.from(roads, (road) => road.lanes.length),
    capacityVps: Float64Array.from(roads, (road) => 0.5 * Math.max(1, road.lanes.length)),
    edgeStart,
    edgeTo,
    edgePenaltyS: edgePenalty,
  };
}
