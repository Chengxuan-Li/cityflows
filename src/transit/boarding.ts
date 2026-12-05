import type { Run } from './blocks';
import type { MoverState } from './mover';

// TASK-455: the boundary between the bus operations, which own the calls, and the riders, who get on
// and off at them (`sim/transit.ts`). Runs, calls and stops are numbered as in the loaded plan.

/** Seconds a person adds to the time persons are in the doors of a train, all doors together. Assumed,
 * not sourced. A bus's are its vehicle type's. */
export const trainBoarding = {
  tram: { boardS: 0.5, alightS: 0.5 },
  sbahn: { boardS: 0.1, alightS: 0.1 },
};

/** What operations ask of the riders. */
export interface BusRiders {
  /** A bus stands at a call; its doors open at `doorsS`, and without riders it would go at `readyS`.
   * Those who get off, and until when persons are in its doors. */
  open(
    run: number,
    call: number,
    timeS: number,
    doorsS: number,
    readyS: number,
  ): { alighted: number; busyS: number };
  /** It goes: those who came aboard, and those it left for want of room. */
  close(run: number): { boarded: number; denied: number };
}

/** What the riders ask of operations (`createBusOperations`). */
export interface BusService {
  readonly runs: Run[];
  under(run: number): {
    block: number;
    call: number;
    standing: { doorsS: number; readyS: number } | null;
  } | null;
  keep(run: number, untilS: number): void;
  fails(run: number, call: number, timeS: number): boolean;
  gone(run: number, call: number): boolean;
  over(run: number): boolean;
  state(block: number): MoverState | null;
}
