/** TASK-400: sim state for the developer debug views, computed only when a snapshot request asks
 * for it. It only reads the run's state: normal runs, their hashes and their snapshots are the
 * same with or without it. */
export interface DebugRequest {
  vehicles?: boolean;
  aircraft?: boolean;
  gridlock?: boolean;
  /** Traffic cells: each cell's tier, load and rates, the exits' FIFOs and each car's delay
   * (`CellsDebug`); nothing without cells. */
  cells?: boolean;
  /** The cells' layout the caller holds (`CellsDebug.layout`): the layout's arrays come only
   * when it differs. */
  cellsLayout?: number;
  /** Traffic cells, the demo camera: the activated cells, whose records come as puppets
   * (`CellsDebug.puppets`; with `cells`). */
  puppetCells?: number[];
}

/** `from` waits for `to` (public ids); `ring`: the link is on a closed wait-for ring. */
export interface WaitLink {
  from: number;
  to: number;
  ring: boolean;
}

export interface VehicleDebug {
  id: number;
  /** The physical leader's public id and the gap to its rear, else 0 and NaN. */
  leader: number;
  gapM: number;
  /** Why it stands or moves: 0 moving, 1 in a queue, 2 a head held at its junction, 3 jammed
   * (the gridlock timer runs), 4 parking, 5 arriving at its destination. */
  wait: number;
  /** Movements ahead on the route, at most eight. */
  route: number[];
  /** The adjacent lane a mandatory change waits for, else -1. */
  wantsLane: number;
}

export interface AircraftDebug {
  id: number;
  /** Half the body plus the claim margin, on the ground; 0 in the air. */
  radiusM: number;
  /** Claimed stretches, in stations along compiled airside edges. */
  reserved: { edge: number; fromM: number; toM: number }[];
}

/** Traffic cells: one cell's state. Rates are vehicles an hour over the last 5 simulated
 * minutes (less at the run's start), counted only for the cell tier's records. */
export interface CellDebug {
  /** 0 micro, 1 queue, 2 cell. */
  tier: number;
  records: number;
  /** Records waiting in its exits' FIFOs. */
  waiting: number;
  /** The records at which it takes no more (`jamShare` of its lane metres / 7.5). */
  storage: number;
  /** Its travel-time factor at its records now. */
  g: number;
  /** Records that came in from another cell or the corridor, and those whose trip began in the
   * cell (their first road, in the lanes, is the cell's). */
  entriesPerH: number;
  departuresPerH: number;
  /** Records that left by an exit road, and those whose trip ends in the cell (onto its last
   * road, in the lanes). */
  exitsPerH: number;
  arrivalsPerH: number;
  /** The model's exit rate now: records / (g x their mean free-flow time in the cell). */
  expectedExitPerH: number;
  /** Its exit roads' rates summed (`exitS`), and with spillback its supply (null without). */
  exitCapacityPerH: number;
  supplyPerH: number | null;
}

/** Punctuality bands of a delay against schedule: under 1 min, 1 to 3, 3 to 10, over 10, and
 * none (no schedule: a bus, or a car not on its trip). */
export const PUNCTUALITY_BANDS_S = [60, 180, 600] as const;
export function punctualityBand(delayS: number) {
  if (Number.isNaN(delayS)) return 4;
  let band = 0;
  while (band < PUNCTUALITY_BANDS_S.length && delayS >= PUNCTUALITY_BANDS_S[band]!) band++;
  return band;
}

/** Traffic cells: every car on the road (driving, or queued at its destination), not only the
 * snapshot's. `detailed` drive in the lanes, `queued` in the queue tier, `records` are the cell
 * tier's; they sum to `onRoad`. `bands`: by `punctualityBand`. The median and 90th percentile
 * delay of those with a schedule (to 5 s; null with none). */
export interface CellsSummary {
  onRoad: number;
  detailed: number;
  queued: number;
  records: number;
  bands: number[];
  medianDelayS: number | null;
  p90DelayS: number | null;
}

/** Traffic cells, the demo camera's stage-1 puppets (note section 20; `packPuppets`): the cell
 * records of the cells asked for, placed on their roads for display, by the records' order. `id`
 * is the vehicle's (public); `lane` the lane its next movement leaves from, `alongM` its place on
 * that lane and movement (below 0: back past the lane's start); `queued` waiting in its exit's
 * queue, `held` at a red stop line. `capped`: records of those cells past the cap, not placed. */
export interface CellPuppets {
  id: Uint32Array;
  cell: Int32Array;
  road: Int32Array;
  lane: Int32Array;
  alongM: Float32Array;
  /** Where the cell clock alone puts it (`alongM` less only for the gap or a red light). */
  freeM: Float32Array;
  lengthM: Float32Array;
  x: Float32Array;
  y: Float32Array;
  heading: Float32Array;
  queued: Uint8Array;
  held: Uint8Array;
  delayS: Float32Array;
  capped: number;
}

export interface CellsDebug {
  /** The layout's id (a hash of its cells): a new one after a load or an edit that changes it. */
  layout: number;
  /** Each road's cell and each node's (-1 the corridor), when the request's `cellsLayout` was not
   * `layout`. */
  cellOfRoad?: Int32Array;
  cellOfNode?: Int32Array;
  /** Each cell's neighbours (cells a movement joins), with the arrays. */
  neighbours?: number[][];
  cells: CellDebug[];
  summary: CellsSummary;
  /** With `DebugRequest.puppetCells`: their records as puppets. */
  puppets?: CellPuppets;
  /** The exit roads with records waiting at their end. */
  fifos: { road: number; waiting: number }[];
  /** By the snapshot's vehicles, in its order: the tier it drives in (0 the lanes, 1 a queue, 2 a
   * record; 3 in a car park, off the road) and its delay against its schedule, s (NaN for a bus or
   * a car not on its trip). */
  carTier: Uint8Array;
  delayS: Float32Array;
}

export interface DebugSnapshot {
  cells?: CellsDebug;
  vehicles?: VehicleDebug[];
  aircraft?: AircraftDebug[];
  vehicleWaits?: WaitLink[];
  aircraftWaits?: WaitLink[];
}

/** Marks the links inside a strongly connected component of two or more members (Tarjan,
 * iterative: a long standing queue would overflow the call stack). */
export function markRings(links: WaitLink[]) {
  const out = new Map<number, number[]>();
  for (const { from, to } of links) {
    let list = out.get(from);
    if (!list) out.set(from, (list = []));
    list.push(to);
  }
  const index = new Map<number, number>();
  const low = new Map<number, number>();
  const component = new Map<number, number>();
  const stack: number[] = [];
  const onStack = new Set<number>();
  let counter = 0;
  for (const root of out.keys()) {
    if (index.has(root)) continue;
    const work: [node: number, edge: number][] = [[root, 0]];
    index.set(root, counter);
    low.set(root, counter++);
    stack.push(root);
    onStack.add(root);
    while (work.length) {
      const top = work.at(-1)!;
      const [node, edge] = top;
      const next = out.get(node)?.[edge];
      if (next !== undefined) {
        top[1]++;
        if (!index.has(next)) {
          index.set(next, counter);
          low.set(next, counter++);
          stack.push(next);
          onStack.add(next);
          work.push([next, 0]);
        } else if (onStack.has(next)) low.set(node, Math.min(low.get(node)!, index.get(next)!));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work.at(-1)![0];
        low.set(parent, Math.min(low.get(parent)!, low.get(node)!));
      }
      if (low.get(node) === index.get(node)) {
        let member: number;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          component.set(member, node);
        } while (member !== node);
      }
    }
  }
  for (const link of links)
    link.ring = link.from !== link.to && component.get(link.from) === component.get(link.to);
  return links;
}
