import type { CompiledCity, DetailArea, Diagnostic } from '../network';
import type { City, Command, HistoryEntry } from '../schema';

export type { Command, HistoryEntry, Patch } from '../schema';

export type CommitResult =
  | { ok: true; city: City; compiled: CompiledCity; diagnostics: Diagnostic[] }
  | { ok: false; diagnostics: Diagnostic[] };

export interface Editor {
  readonly city: City;
  readonly compiled: CompiledCity;
  apply(command: Command): CommitResult;
  undo(): CommitResult | null;
  redo(): CommitResult | null;
  readonly canUndoDisplayOnly: boolean;
  readonly canRedoDisplayOnly: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly history: readonly HistoryEntry[];
  /** TASK-523: moves the compiled city's walk detail (`withWalkDetail`); not an edit. */
  moveDetail(detail: DetailArea): CompiledCity;
  /** TASK-523: `moveDetail` a piece at a time; it takes effect only once the steps end, and only
   * if the compiled city is still the one they started from (else they return null). */
  moveDetailSteps(detail: DetailArea): Generator<string, CompiledCity | null, void>;
}
