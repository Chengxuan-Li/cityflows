import type { CoreRecords } from './core-run';

/** Tiled region, phase B: the messages between the page and the traffic's worker. */

export type ToWorker =
  /** TASK-584: the core's file (gzipped), as the page read it from its one tile source (release.ts),
   * transferred, and how long that read took; and the opening time. TASK-734: a day with parts
   * sends its head (`parts/head.bin.gz`) and the blocks in view (day.ts `blockOfTile`). */
  | { type: 'init'; core: ArrayBuffer; fetchMs: number; atS: number; view?: string[] }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'speed'; speed: number }
  | { type: 'pauseAt'; timeS: number }
  /** Back to the opening time, a new run of the same core (the app's Restart). */
  | { type: 'restart' }
  /** TASK-577: the run at `timeS` (within the core's window), as the day clock asks: on from where
   * it is when that is later, else a new run warmed up to it. `id` comes back in the snapshots. */
  | { type: 'seek'; timeS: number; id: number }
  | { type: 'hash'; id: number }
  /** TASK-587: a day's slice file (`day/<k>.bin.gz`, gzipped) the worker asked for, read by the
   * page from its source. */
  | { type: 'slice'; slice: number; file: ArrayBuffer }
  /** TASK-734: a file the worker asked for (`want`'s `files`), read by the page from its source. */
  | { type: 'file'; path: string; file: ArrayBuffer }
  /** TASK-734: the blocks of the map tiles the view wants, nearest first. */
  | { type: 'view'; blocks: string[] };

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
  /** TASK-587: a day's traffic (day.ts): its slices (`startS` 0, `endS` 24 h), else null. */
  day: { sliceS: number; slices: number } | null;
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
  /** TASK-587: a day's slices decoded in the worker and their size (MB of arrays), else null;
   * TASK-734: and the parts read of the time's slice. */
  slices: { loaded: number[]; decodedMB: number; parts: number } | null;
}

export type ToPage =
  | CoreLayoutMessage
  | SnapshotMessage
  | { type: 'ready'; warmUpMs: number; timeS: number }
  | { type: 'hash'; id: number; hash: number; timeS: number }
  /** TASK-587: the day's slices the worker needs, the most wanted first; TASK-734: and other
   * files of the traffic's (parts, the whole network), those first. */
  | { type: 'want'; slices: number[]; files?: string[] }
  | { type: 'error'; message: string };
