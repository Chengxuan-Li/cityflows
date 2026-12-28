import type { Vec2 } from '../geo/vec2';
import type { CompiledCity, CSignal } from '../network';
import { simplifyLine } from '../network/simplify';
import { convexHull } from '../render/debug-geometry';
import { freeFlowLinkCosts } from '../routing';
import type { CellParams, TripRequest } from '../schema';
import type { CellLayout, CellsCalibration } from '../sim/cells';
import type { createEngine } from '../sim/engine';
import { signalControllers } from '../sim/signals';
import { COMPLETED, DRIVING, FAILED, IN_LOT, QUEUED_DESTINATION } from '../sim/vehicle';
import type { CoreInput, CoreMeta } from './core';
import { CELL_KIND, MAP_KIND } from './detail';
import { encodeTiled } from './format';

export { CELL_KIND, MAP_KIND };

/**
 * Tiled region: what the tile builder (bench/tiles-build.ts) and the tests make of a compiled city
 * and a run of today's engine: the trips with their routes, the core's input, the map tiles and
 * the cells' detail packages.
 */

type Engine = ReturnType<typeof createEngine>;
export type CapturedTrip = CoreInput['trips'][number];

/**
 * Runs `engine` to `untilS` and takes each car trip's route as it departs (the route the engine's
 * router gave it at its departure, before any reroute), with where on its first road it started
 * and where on its last its destination lies. A trip is looked at every `everySteps` steps from
 * its scheduled departure till it drives; one that walks, fails or never leaves is not taken.
 * Returned by departure in the run (the outcome's `departedS`), then trip index.
 */
export function captureTrips(
  engine: Engine,
  compiled: CompiledCity,
  trips: readonly TripRequest[],
  untilS: number,
  { everySteps = 10, progress }: { everySteps?: number; progress?: (timeS: number) => void } = {},
): CapturedTrip[] {
  const order = trips
    .map((_, id) => id)
    .filter((id) => trips[id]!.mode === 'car')
    .sort((a, b) => trips[a]!.departS - trips[b]!.departS || a - b);
  let next = 0;
  let pending: number[] = [];
  const taken: {
    id: number;
    seenS: number;
    startFrac: number;
    endFrac: number;
    roads: number[];
  }[] = [];
  let steps = 0;
  let nextProgressS = engine.timeS + 600;
  const look = () => {
    const probe = engine.probe();
    const timeS = engine.timeS;
    while (next < order.length && trips[order[next]!]!.departS <= timeS + 1e-9)
      pending.push(order[next++]!);
    pending = pending.filter((id) => {
      const state = probe.state[id]!;
      if (state === COMPLETED || state === FAILED) return false;
      const route = probe.route[id];
      if (!route || (state !== DRIVING && state !== IN_LOT && state !== QUEUED_DESTINATION))
        return true;
      const first = route.roads[0]!;
      const last = route.roads.at(-1)!;
      const lane = probe.lane[id]!;
      const onFirst =
        lane >= 0 && lane < compiled.lanes.length && compiled.lanes[lane]!.road === first;
      const share = (positionM: number, lengthM: number) =>
        lengthM > 0 ? Math.min(1, Math.max(0, positionM / lengthM)) : 0;
      const startFrac = onFirst ? share(probe.position[id]!, compiled.lanes[lane]!.lengthM) : 0;
      const connector = compiled.connectors[probe.destination[id]!];
      const endLane = connector && compiled.lanes[connector.lane];
      const endFrac = endLane?.road === last ? share(connector!.positionM, endLane.lengthM) : 1;
      taken.push({ id, seenS: timeS, startFrac, endFrac, roads: route.roads.slice() });
      return false;
    });
  };
  while (engine.timeS + 1e-8 < untilS) {
    engine.step(1);
    if (++steps % everySteps === 0) look();
    if (progress && engine.timeS >= nextProgressS) {
      progress(engine.timeS);
      nextProgressS += 600;
    }
  }
  look();
  const outcomes = engine.metrics().tripOutcomes!;
  return taken
    .map(({ id, seenS, startFrac, endFrac, roads }) => ({
      source: id,
      departS: trips[id]!.departS,
      startS: outcomes[id]?.departedS ?? seenS,
      startFrac,
      endFrac,
      roads,
    }))
    .sort((a, b) => a.startS - b.startS || a.source - b.source);
}

/** The road classes in the core's order (`CoreInput.roads.roadClass` indexes it). */
export const ROAD_CLASSES = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'residential',
  'service',
  'ramp',
];

/** The core's input from a compiled city, its cells' layout and calibration, and the trips. */
export function coreInput(
  compiled: CompiledCity,
  layout: CellLayout,
  cellParams: CellParams,
  calibration: CellsCalibration | undefined,
  meta: Omit<CoreMeta, 'calibration' | 'cellParams' | 'roadClasses'>,
  trips: CapturedTrip[],
): CoreInput {
  const { roads, nodes } = compiled;
  const members = Array.from({ length: layout.cellCount }, () => [] as Vec2[]);
  nodes.forEach((node, n) => {
    const c = layout.cellOfNode[n]!;
    if (c >= 0) members[c]!.push(node.pos);
  });
  return {
    meta: { ...meta, cellParams, roadClasses: ROAD_CLASSES },
    ...(calibration && { calibration }),
    roads: {
      from: Int32Array.from(roads, (r) => r.from),
      to: Int32Array.from(roads, (r) => r.to),
      lengthM: Float64Array.from(roads, (r) => r.lengthM),
      freeFlowS: freeFlowLinkCosts(compiled).roadTravelTimeS,
      lanes: Uint8Array.from(roads, (r) => r.lanes.length),
      roadClass: Uint8Array.from(roads, (r) => {
        const k = ROAD_CLASSES.indexOf(r.roadClass);
        if (k < 0) throw new Error(`Unknown road class ${r.roadClass}`);
        return k;
      }),
      cell: layout.cellOfRoad,
      byAirside: layout.byAirside,
    },
    nodeSignal: Uint8Array.from(nodes, (node) => Number(node.control === 'signal')),
    cells: {
      count: layout.cellCount,
      cellOfNode: layout.cellOfNode,
      laneM: layout.laneM,
      neighbours: layout.neighbours,
      hulls: members.map((points) => convexHull(points).map((k) => points[k]!)),
    },
    trips,
  };
}

function flat(lines: readonly (readonly Vec2[])[]) {
  const offsets = new Uint32Array(lines.length + 1);
  lines.forEach((line, i) => (offsets[i + 1] = offsets[i]! + line.length));
  const xy = new Float32Array(2 * offsets[lines.length]!);
  let k = 0;
  for (const line of lines)
    for (const { x, y } of line) {
      xy[k++] = x;
      xy[k++] = y;
    }
  return { offsets, xy };
}

export interface MapTileMeta {
  col: number;
  row: number;
  tileM: number;
  /** The tile's square, and the box of its roads' lines (min x, min y, max x, max y). */
  square: [number, number, number, number];
  bbox: [number, number, number, number];
}

/**
 * The map tiles: each road's line (its middle lane's polyline, simplified to `tolM`) in the
 * `tileM` square of the grid from `origin` that holds the point halfway along it, with its cell.
 * Tiles by `<col>-<row>`, encoded (before gzip); the grid's origin and extent. The grid is laid
 * from the `tileM` multiple below the roads' lowest x and y, or from `gridOrigin` (large regions:
 * the global grid's, grid.ts, its z14 tiles keyed by their global x and y).
 */
export function buildMapTiles(
  compiled: CompiledCity,
  cellOfRoad: Int32Array,
  tileM = 2000,
  tolM = 1.5,
  gridOrigin?: { x: number; y: number },
) {
  const lines = compiled.roads.map((road) => {
    const lane = compiled.lanes[road.lanes[Math.floor(road.lanes.length / 2)]!]!;
    return { lane, line: simplifyLine(lane.polyline, tolM) };
  });
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { line } of lines)
    for (const { x, y } of line) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  const origin = gridOrigin ?? {
    x: Math.floor(minX / tileM) * tileM,
    y: Math.floor(minY / tileM) * tileM,
  };
  const byTile = new Map<string, number[]>();
  lines.forEach(({ lane }, r) => {
    const half = lane.lengthM / 2;
    let i = 1;
    while (i < lane.polyline.length - 1 && lane.cumulative[i]! < half) i++;
    const a = lane.polyline[i - 1]!;
    const b = lane.polyline[i]!;
    const span = lane.cumulative[i]! - lane.cumulative[i - 1]!;
    const t = span > 0 ? (half - lane.cumulative[i - 1]!) / span : 0;
    const col = Math.floor((a.x + (b.x - a.x) * t - origin.x) / tileM);
    const row = Math.floor((a.y + (b.y - a.y) * t - origin.y) / tileM);
    const key = `${col}-${row}`;
    let list = byTile.get(key);
    if (!list) byTile.set(key, (list = []));
    list.push(r);
  });
  const tiles = new Map<string, Uint8Array>();
  for (const key of [...byTile.keys()].sort()) {
    const ids = byTile.get(key)!;
    const [col, row] = key.split('-').map(Number) as [number, number];
    const { offsets, xy } = flat(ids.map((r) => lines[r]!.line));
    const bbox: MapTileMeta['bbox'] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let k = 0; k < xy.length; k += 2) {
      bbox[0] = Math.min(bbox[0], xy[k]!);
      bbox[1] = Math.min(bbox[1], xy[k + 1]!);
      bbox[2] = Math.max(bbox[2], xy[k]!);
      bbox[3] = Math.max(bbox[3], xy[k + 1]!);
    }
    const x0 = origin.x + col * tileM;
    const y0 = origin.y + row * tileM;
    const meta: MapTileMeta = { col, row, tileM, square: [x0, y0, x0 + tileM, y0 + tileM], bbox };
    tiles.set(
      key,
      encodeTiled(MAP_KIND, meta, {
        road: Int32Array.from(ids),
        cell: Int32Array.from(ids, (r) => cellOfRoad[r]!),
        offsets,
        xy,
      }),
    );
  }
  return {
    origin,
    tileM,
    cols: Math.floor((maxX - origin.x) / tileM) + 1,
    rows: Math.floor((maxY - origin.y) / tileM) + 1,
    bbox: [minX, minY, maxX, maxY] as [number, number, number, number],
    tiles,
  };
}

/** Each node's signal program as the run times it: the compiled one, with the greens of a
 * demand-split controller as the engine split them (`signalTiming`). */
export function runSignals(compiled: CompiledCity, timing: Record<string, number[]>) {
  const timed: (CSignal | null)[] = compiled.nodes.map((node) => node.signal);
  for (const { id, nodes } of signalControllers(compiled)) {
    const greens = timing[id];
    if (!greens) continue;
    for (const n of nodes) {
      const signal = timed[n]!;
      timed[n] = {
        ...signal,
        phases: signal.phases.map((phase, p) => ({ ...phase, durationS: greens[p]! })),
        cycleS: greens.reduce((sum, s) => sum + s + signal.amberS + signal.allRedS, 0),
      };
    }
  }
  return timed;
}

export interface CellDetailMeta {
  cell: number;
  /** Signals by flag (`signalFlags`): 1 actuated (the program is its fixed fallback: in a coarse
   * cell its detectors see no car), 2 demand-split (the greens are the run's split). */
  signals: number;
  actuated: number;
}

/** Each cell's lanes (by their road's cell), movements (by their from lane's) and nodes, as
 * positions in the compiled lists: what `buildCellDetail` takes of each cell, listed once for all of them
 * (TASK-523: a region's thousands of cells each filtered all its lanes and movements). */
export function cellMembers(compiled: CompiledCity, layout: CellLayout) {
  const lists = () => Array.from({ length: layout.cellCount }, () => [] as number[]);
  const lanes = lists(),
    movements = lists(),
    nodes = lists();
  compiled.lanes.forEach((lane, i) => {
    const c = layout.cellOfRoad[lane.road]!;
    if (c >= 0) lanes[c]!.push(i);
  });
  compiled.movements.forEach((m, i) => {
    const c = layout.cellOfRoad[compiled.lanes[m.fromLane]!.road]!;
    if (c >= 0) movements[c]!.push(i);
  });
  compiled.nodes.forEach((node, i) => {
    const c = layout.cellOfNode[node.idx]!;
    if (c >= 0) nodes[c]!.push(i);
  });
  return { lanes, movements, nodes };
}

export type CellMembers = ReturnType<typeof cellMembers>;

/**
 * Cell `cell`'s detail package, for the puppets of an activated cell: its lanes (road, index,
 * polyline, length, stop line), the movements from them (lanes, roads, polyline, length) and the
 * signal programs of its nodes (offset, amber, all red, cycle; each phase's green and movements),
 * enough to colour a movement from the time alone (`signalStateAt`). Lanes and movements by their
 * compiled index; lines simplified to `tolM`. Encoded, before gzip.
 */
export function buildCellDetail(
  compiled: CompiledCity,
  layout: CellLayout,
  cell: number,
  timed: readonly (CSignal | null)[],
  tolM = 0.1,
  members?: CellMembers,
) {
  const lanes = members
    ? members.lanes[cell]!.map((l) => compiled.lanes[l]!)
    : compiled.lanes.filter((lane) => layout.cellOfRoad[lane.road] === cell);
  const movements = members
    ? members.movements[cell]!.map((m) => compiled.movements[m]!)
    : compiled.movements.filter(
        (m) => layout.cellOfRoad[compiled.lanes[m.fromLane]!.road] === cell,
      );
  const signals = (
    members
      ? members.nodes[cell]!.map((n) => compiled.nodes[n]!)
      : compiled.nodes.filter((node) => layout.cellOfNode[node.idx] === cell)
  ).filter((node) => timed[node.idx]);
  const laneLines = flat(lanes.map((lane) => simplifyLine(lane.polyline, tolM)));
  const movementLines = flat(movements.map((m) => simplifyLine(m.polyline, tolM)));
  const programs = signals.map((node) => timed[node.idx]!);
  const phaseOffsets = new Uint32Array(programs.length + 1);
  programs.forEach((p, i) => (phaseOffsets[i + 1] = phaseOffsets[i]! + p.phases.length));
  const phases = programs.flatMap((p) => p.phases);
  const phaseMovementOffsets = new Uint32Array(phases.length + 1);
  phases.forEach(
    (p, i) => (phaseMovementOffsets[i + 1] = phaseMovementOffsets[i]! + p.movements.length),
  );
  const flags = Uint8Array.from(signals, (node) => {
    const signal = node.signal!;
    return (signal.actuated ? 1 : 0) | (signal.demandSplit ? 2 : 0);
  });
  const meta: CellDetailMeta = {
    cell,
    signals: signals.length,
    actuated: flags.reduce((k, f) => k + (f & 1), 0),
  };
  return encodeTiled(CELL_KIND, meta, {
    lane: Int32Array.from(lanes, (l) => l.idx),
    laneRoad: Int32Array.from(lanes, (l) => l.road),
    laneIndex: Uint8Array.from(lanes, (l) => l.lane),
    laneLengthM: Float32Array.from(lanes, (l) => l.lengthM),
    laneStopM: Float32Array.from(lanes, (l) => l.stopM),
    laneOffsets: laneLines.offsets,
    laneXy: laneLines.xy,
    movement: Int32Array.from(movements, (m) => m.idx),
    movementFromLane: Int32Array.from(movements, (m) => m.fromLane),
    movementToLane: Int32Array.from(movements, (m) => m.toLane),
    movementFromRoad: Int32Array.from(movements, (m) => compiled.lanes[m.fromLane]!.road),
    movementToRoad: Int32Array.from(movements, (m) => compiled.lanes[m.toLane]!.road),
    movementLengthM: Float32Array.from(movements, (m) => m.lengthM),
    movementOffsets: movementLines.offsets,
    movementXy: movementLines.xy,
    signalNode: Int32Array.from(signals, (node) => node.idx),
    signalFlags: flags,
    signalOffsetS: Float64Array.from(programs, (p) => p.offsetS),
    signalAmberS: Float64Array.from(programs, (p) => p.amberS),
    signalAllRedS: Float64Array.from(programs, (p) => p.allRedS),
    signalCycleS: Float64Array.from(programs, (p) => p.cycleS),
    phaseOffsets,
    phaseGreenS: Float64Array.from(phases, (p) => p.durationS),
    phaseMovementOffsets,
    phaseMovements: Int32Array.from(phases.flatMap((p) => p.movements)),
  });
}
