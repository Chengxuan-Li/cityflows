import type {
  CompiledCity,
  CompileOptions,
  CompileResult,
  DetailArea,
  Diagnostic,
} from '../network';
import type { City, Command, HistoryEntry, Patch } from '../schema';
import type { CommandPatch } from './commands/types';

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
  /** Traffic cells, Track 4: `apply`, `undo` and `redo` with the command's patch and the compile
   * done by `work` (a worker holding a copy of the city), the same steps otherwise. */
  applyWith(command: Command, work: EditorWork): Promise<CommitResult>;
  undoWith(work: EditorWork): Promise<CommitResult | null>;
  redoWith(work: EditorWork): Promise<CommitResult | null>;
  /** Track 4: called each time the city becomes `applyPatch(city, patch)` at `version`, so a
   * copy elsewhere can follow it. Returns the unsubscribe. */
  onChange(listener: (patch: Patch, version: number) => void): () => void;
}

/** Traffic cells, Track 4: an edit's two costly steps, on a copy of the editor's city that follows
 * it (`Editor.onChange`). `patch`: `dispatch(city, command)`. `compile`: `compile(candidate,
 * undefined, options)`, where `candidate` is `applyPatch(city, patch)` at its version (the copy
 * makes its own from `patch`; the result's facilities are `candidate`'s own objects). */
export interface EditorWork {
  patch(command: Command): Promise<CommandPatch>;
  compile(patch: Patch, candidate: City, options: CompileOptions): Promise<CompileResult>;
}
