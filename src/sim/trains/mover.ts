import type { RailService, TrainStatus } from '../../network/trains';

export const CROSSING_OPEN = 0;
export const CROSSING_WARNING = 1;
export const CROSSING_CLOSED = 2;

/** TASK-454: the trains of a run. The level crossings tell it which of them road vehicles hold and
 * ask it which close. */
export interface RailMover extends RailService {
  /** Per facility of the rail graph, 1 where a planned train passes. */
  readonly served: Uint8Array;
  /** Whether trains may run apart from the published timetable. */
  readonly controlled: boolean;
  /** One step from `timeS`; `occupied`: per facility, 1 where road vehicles hold it. */
  step(timeS: number, occupied: Uint8Array): void;
  /** After a live edit, against the road vehicles as they stand. */
  settle(occupied: Uint8Array): void;
  /** Adds each facility's state (open, warning, closed) at the end of the last step. */
  crossings(states: Uint8Array): void;
  /** The trains' own states, those waiting outside the map included; null on the timetable. */
  status(): TrainStatus[] | null;
  /** Its own state for the run's hash, null where the timetable says it all. */
  hash(): number | null;
}
