import type { CoreRecords } from './core-run';

/** Tiled region, phase B: the messages between the page and the traffic's worker. */

export type ToWorker =
  /** TASK-584: the core's file (gzipped), as the page read it from its one tile source (release.ts),
   * transferred, and how long that read took; and the opening time. */
  | { type: 'init'; core: ArrayBuffer; fetchMs: number; atS: number }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'speed'; speed: number }
  | { type: 'pauseAt'; timeS: number }
  /** Back to the opening time, a new run of the same core (the app's Restart). */
  | { type: 'restart' }
  /** TASK-577: the run at `timeS` (within the core's window), as the day clock asks: on from where
   * it is when that is later, else a new run warmed up to it. `id` comes back in the snapshots. */
  | { type: 'seek'; timeS: number; id: number }
  | { type: 'hash'; id: number };

export interface CoreLayoutMessage {
  type: 'core';
  /** The core's gzipped bytes, and how long it took to fetch and to gunzip and decode. */
  bytes: number;
  fetchMs: number;
  decodeMs: number;
  startS: number;
  endS: number;
  roadCount: number;
  cellCount: number;
  trips: number;
  neighbourOffsets: Uint32Array;
  neighbours: Int32Array;
  hullOffsets: Uint32Array;
  hullXy: Float32Array;
}

export interface SnapshotMessage {
  type: 'snapshot';
  timeS: number;
  playing: boolean;
  speed: number;
  trips: number;
  departed: number;
  onRoad: number;
  done: number;
  records: CoreRecords;
  /** TASK-577: the last seek made (its `id`; 0 before any). */
  seek: number;
}

export type ToPage =
  | CoreLayoutMessage
  | SnapshotMessage
  | { type: 'ready'; warmUpMs: number; timeS: number }
  | { type: 'hash'; id: number; hash: number; timeS: number }
  | { type: 'error'; message: string };
