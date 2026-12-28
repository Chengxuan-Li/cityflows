import type { CellParams } from '../schema';
import type { CellsCalibration } from '../sim/cells';
import { arraysOf, encodeTiled, type TiledFile } from './format';

/**
 * Tiled region: the core package, what the core runner (`core-run.ts`) runs from alone. Per road
 * its nodes, length, free-flow time (the engine's `roadFreeFlowS`), lanes, class, cell (-1 on the
 * corridor) and whether it lies by an airside; per node its control; the cells' layout and the
 * calibration of their model; the trips, each with its departure (scheduled, and as it left in the
 * run its route was taken from) and its route as road ids, delta and zigzag varint coded.
 */

export const CORE_KIND = 'cityflows-tiled-core';

export interface CoreMeta {
  /** The scenario's start and end, the engine's step and the gridlock time (`gridlock.respawnS`). */
  startS: number;
  endS: number;
  dtS: number;
  respawnS: number;
  /** The cell parameters the run used, every one resolved. */
  cellParams: CellParams;
  roadClasses: string[];
  calibration: {
    laneKm: number;
    cells: number;
    roads: number;
    generic: CellsCalibration['generic'];
    dischargeGeneric: [number, number] | null;
    supply: boolean;
  } | null;
  /** Where the trips came from: the source archive's hash and the run that routed them. */
  source: Record<string, string | number>;
}

export interface CoreInput {
  meta: Omit<CoreMeta, 'calibration'>;
  calibration?: CellsCalibration;
  roads: {
    from: Int32Array;
    to: Int32Array;
    lengthM: Float64Array;
    freeFlowS: Float64Array;
    lanes: Uint8Array;
    roadClass: Uint8Array;
    cell: Int32Array;
    byAirside: Uint8Array;
  };
  nodeSignal: Uint8Array;
  cells: {
    count: number;
    cellOfNode: Int32Array;
    laneM: Float64Array;
    neighbours: readonly (readonly number[])[];
    /** Each cell's hull: the convex hull of its nodes' positions (`convexHull`), counter-clockwise;
     * the demo camera's activation needs it before any tile. */
    hulls: readonly (readonly { x: number; y: number }[])[];
  };
  /** In core order: by departure in the run, then source id. */
  trips: {
    /** The run's vehicle (the scenario's trip index). */
    source: number;
    /** Scheduled departure, and when the car left in the run. */
    departS: number;
    startS: number;
    /** Where on its first road it started and on its last it ends, as a share of the road. */
    startFrac: number;
    endFrac: number;
    roads: ArrayLike<number>;
  }[];
}

/** Times are kept to the engine's step (tenths of a second); shares to 1/255. */
const TENTHS = 10;
const SHARE = 255;

/** The routes' roads as zigzag varint deltas. TASK-590: into a buffer that grows, as a day's
 * routes at a 15 % share (some 300 million bytes) are beyond a plain array's length. */
function varints(trips: CoreInput['trips']) {
  let out = new Uint8Array(1 << 20);
  let n = 0;
  const push = (byte: number) => {
    if (n === out.length) {
      const grown = new Uint8Array(out.length * 2);
      grown.set(out);
      out = grown;
    }
    out[n++] = byte;
  };
  for (const { roads } of trips) {
    let last = 0;
    for (let i = 0; i < roads.length; i++) {
      const delta = roads[i]! - last;
      last = roads[i]!;
      let v = delta >= 0 ? delta * 2 : -delta * 2 - 1;
      while (v >= 0x80) {
        push((v & 0x7f) | 0x80);
        v = Math.floor(v / 0x80);
      }
      push(v);
    }
  }
  return out.slice(0, n);
}

export function encodeCore(input: CoreInput) {
  const { calibration, roads, cells, trips } = input;
  const meta: CoreMeta = {
    ...input.meta,
    calibration: calibration
      ? {
          laneKm: calibration.laneKm,
          cells: calibration.cells,
          roads: calibration.roads,
          generic: calibration.generic,
          dischargeGeneric: calibration.discharge?.generic ?? null,
          supply: !!calibration.supply,
        }
      : null,
  };
  const gOffsets = new Uint32Array(cells.count + 1);
  const gN: number[] = [];
  const gG: number[] = [];
  for (let c = 0; c < cells.count; c++) {
    const table = calibration?.g[c];
    if (table) {
      gN.push(...table[0]);
      gG.push(...table[1]);
    }
    gOffsets[c + 1] = gN.length;
  }
  const neighbourOffsets = new Uint32Array(cells.count + 1);
  cells.neighbours.forEach(
    (list, c) => (neighbourOffsets[c + 1] = neighbourOffsets[c]! + list.length),
  );
  const hullOffsets = new Uint32Array(cells.count + 1);
  cells.hulls.forEach((ring, c) => (hullOffsets[c + 1] = hullOffsets[c]! + ring.length));
  const tenths = (s: number) => Math.round(s * TENTHS);
  return encodeTiled(CORE_KIND, meta, {
    roadFrom: roads.from,
    roadTo: roads.to,
    roadLengthM: Float32Array.from(roads.lengthM),
    roadFreeFlowS: roads.freeFlowS,
    roadLanes: roads.lanes,
    roadClass: roads.roadClass,
    roadCell: roads.cell,
    roadByAirside: roads.byAirside,
    nodeSignal: input.nodeSignal,
    cellOfNode: cells.cellOfNode,
    cellLaneM: cells.laneM,
    neighbourOffsets,
    neighbours: Int32Array.from(cells.neighbours.flat()),
    hullOffsets,
    hullXy: Float32Array.from(cells.hulls.flatMap((ring) => ring.flatMap((p) => [p.x, p.y]))),
    gOffsets,
    gN: Float64Array.from(gN),
    gG: Float64Array.from(gG),
    dischargeRoads: Int32Array.from(calibration?.discharge?.roads ?? []),
    dischargeVph: Float64Array.from(calibration?.discharge?.vph ?? []),
    supplyPeak: Float64Array.from(calibration?.supply?.peak ?? []),
    supplyXj: Float64Array.from(calibration?.supply?.xj ?? []),
    tripSource: Int32Array.from(trips, (t) => t.source),
    tripDepart: Uint32Array.from(trips, (t) => tenths(t.departS)),
    tripStart: Uint32Array.from(trips, (t) => tenths(t.startS)),
    tripStartShare: Uint8Array.from(trips, (t) => Math.round(t.startFrac * SHARE)),
    tripEndShare: Uint8Array.from(trips, (t) => Math.round(t.endFrac * SHARE)),
    routeLength: Uint16Array.from(trips, (t) => t.roads.length),
    routeBytes: varints(trips),
  });
}

/** The core as the runner reads it. */
export interface Core {
  meta: CoreMeta;
  roadFrom: Int32Array;
  roadTo: Int32Array;
  roadLengthM: Float32Array;
  roadFreeFlowS: Float64Array;
  roadLanes: Uint8Array;
  roadClass: Uint8Array;
  roadCell: Int32Array;
  roadByAirside: Uint8Array;
  nodeSignal: Uint8Array;
  cellOfNode: Int32Array;
  cellLaneM: Float64Array;
  neighbourOffsets: Uint32Array;
  neighbours: Int32Array;
  /** Cell `c`'s hull is the points `hullOffsets[c]` to `hullOffsets[c + 1] - 1` of `hullXy`. */
  hullOffsets: Uint32Array;
  hullXy: Float32Array;
  calibration: CellsCalibration | undefined;
  trips: {
    count: number;
    source: Int32Array;
    departS: Float64Array;
    startS: Float64Array;
    startFrac: Float64Array;
    endFrac: Float64Array;
    /** Trip `i`'s roads are `roads[offsets[i]]` to `roads[offsets[i + 1] - 1]`. */
    offsets: Uint32Array;
    roads: Int32Array;
  };
}

export function decodeCore(file: TiledFile): Core {
  if (file.kind !== CORE_KIND) throw new Error(`Not a core: ${file.kind}`);
  const meta = file.meta as CoreMeta;
  const a = arraysOf(file, {
    roadFrom: Int32Array,
    roadTo: Int32Array,
    roadLengthM: Float32Array,
    roadFreeFlowS: Float64Array,
    roadLanes: Uint8Array,
    roadClass: Uint8Array,
    roadCell: Int32Array,
    roadByAirside: Uint8Array,
    nodeSignal: Uint8Array,
    cellOfNode: Int32Array,
    cellLaneM: Float64Array,
    neighbourOffsets: Uint32Array,
    neighbours: Int32Array,
    hullOffsets: Uint32Array,
    hullXy: Float32Array,
    gOffsets: Uint32Array,
    gN: Float64Array,
    gG: Float64Array,
    dischargeRoads: Int32Array,
    dischargeVph: Float64Array,
    supplyPeak: Float64Array,
    supplyXj: Float64Array,
    tripSource: Int32Array,
    tripDepart: Uint32Array,
    tripStart: Uint32Array,
    tripStartShare: Uint8Array,
    tripEndShare: Uint8Array,
    routeLength: Uint16Array,
    routeBytes: Uint8Array,
  });
  const count = a.tripSource.length;
  const offsets = new Uint32Array(count + 1);
  for (let i = 0; i < count; i++) offsets[i + 1] = offsets[i]! + a.routeLength[i]!;
  const roads = new Int32Array(offsets[count]!);
  const bytes = a.routeBytes;
  let at = 0;
  for (let i = 0; i < count; i++) {
    let last = 0;
    for (let k = offsets[i]!; k < offsets[i + 1]!; k++) {
      let v = 0;
      let scale = 1;
      for (;;) {
        const b = bytes[at++]!;
        v += (b & 0x7f) * scale;
        if (b < 0x80) break;
        scale *= 0x80;
      }
      last += v % 2 ? -(v + 1) / 2 : v / 2;
      roads[k] = last;
    }
  }
  if (at !== bytes.length) throw new Error('Core routes: bytes left over');
  const c = meta.calibration;
  const cellCount = a.cellLaneM.length;
  const calibration: CellsCalibration | undefined = c
    ? {
        laneKm: c.laneKm,
        cells: c.cells,
        roads: c.roads,
        generic: c.generic,
        g: Object.fromEntries(
          Array.from({ length: cellCount }, (_, cell) => {
            const [from, to] = [a.gOffsets[cell]!, a.gOffsets[cell + 1]!];
            const table: [number[], number[]] = [
              Array.from(a.gN.subarray(from, to)),
              Array.from(a.gG.subarray(from, to)),
            ];
            return [String(cell), table] as [string, [number[], number[]]];
          }).filter(([, [n]]) => n.length),
        ),
        ...(c.dischargeGeneric && {
          discharge: {
            generic: c.dischargeGeneric,
            roads: Array.from(a.dischargeRoads),
            vph: Array.from(a.dischargeVph),
          },
        }),
        ...(c.supply && { supply: { peak: Array.from(a.supplyPeak), xj: Array.from(a.supplyXj) } }),
      }
    : undefined;
  const seconds = (tenths: Uint32Array) => Float64Array.from(tenths, (t) => t / TENTHS);
  const share = (shares: Uint8Array) => Float64Array.from(shares, (s) => s / SHARE);
  return {
    meta,
    roadFrom: a.roadFrom,
    roadTo: a.roadTo,
    roadLengthM: a.roadLengthM,
    roadFreeFlowS: a.roadFreeFlowS,
    roadLanes: a.roadLanes,
    roadClass: a.roadClass,
    roadCell: a.roadCell,
    roadByAirside: a.roadByAirside,
    nodeSignal: a.nodeSignal,
    cellOfNode: a.cellOfNode,
    cellLaneM: a.cellLaneM,
    neighbourOffsets: a.neighbourOffsets,
    neighbours: a.neighbours,
    hullOffsets: a.hullOffsets,
    hullXy: a.hullXy,
    calibration,
    trips: {
      count,
      source: a.tripSource,
      departS: seconds(a.tripDepart),
      startS: seconds(a.tripStart),
      startFrac: share(a.tripStartShare),
      endFrac: share(a.tripEndShare),
      offsets,
      roads,
    },
  };
}
