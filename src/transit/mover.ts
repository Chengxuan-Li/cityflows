// TASK-420, TASK-450: the boundary between operations, which own the plan, the blocks, dwell and the
// ledger, and the movers that drive: buses in traffic, trains on signal blocks. Types only; all
// numbers of patterns, stops and so on are compiled indices (`CompiledCity.transit`).

/** What a mover knows before anything drives: planned times, from which runs and blocks come. */
export interface RunTimes {
  /** Seconds between the stops of a pattern, standing at them left out; null for a pattern this
   * mover does not drive. */
  legsS(pattern: number): number[] | null;
  /** Seconds from the last stop of a pattern to the first of the line's next one. */
  turnS(pattern: number): number;
}

export interface MoverState {
  x: number;
  y: number;
  heading: number;
  speedMps: number;
  /** The stop it stands at, and since when; null on its way. */
  at: { stop: number; sinceS: number } | null;
}

/** A point of a road lane. */
export interface MoverPoint {
  lane: number;
  positionM: number;
}

export type MoverCommand =
  /** TASK-452: onto the road at one of these points, or from the layover bay of a stop. */
  | { kind: 'leaveDepot'; from?: MoverPoint[]; stop?: number }
  /** The stop it calls at next. TASK-452: `roads` bind, -1 for one that is closed; null or absent,
   * the mover finds its way. It waits at that stop until `layoverUntilS`, off the lane if it can. */
  | { kind: 'drive'; stop: number; roads?: number[] | null; layoverUntilS?: number }
  | { kind: 'dwell'; untilS: number } // the doors close then
  | { kind: 'hold'; untilS: number } // and it waits for the timetable or a connection
  | { kind: 'skipStop'; stop: number } // drives past a stop it was sent to
  | { kind: 'limit'; factor: number } // of the speed it would drive at
  | { kind: 'cancel'; reason: string } // the rest of the run; it goes on as it is told next
  /** The block ends: to the depot, or off the map; without points, where it stands. */
  | { kind: 'finish'; to?: MoverPoint[]; roads?: number[] | null };

/** What a vehicle would enter next. */
export type MoverPlace =
  | { kind: 'road'; road: number }
  | { kind: 'stop'; stop: number }
  | { kind: 'track'; track: number };

/** One vehicle a block. */
export interface Mover {
  readonly times: RunTimes;
  /** Null before the vehicle has left the depot, off the map, and after its block. */
  state(block: number): MoverState | null;
  canEnter(block: number, place: MoverPlace): boolean;
  /** False where it cannot: no way leads there. */
  command(block: number, command: MoverCommand, timeS: number): boolean | void;
}
