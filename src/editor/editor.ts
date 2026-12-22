import {
  compile,
  withWalkDetail,
  withWalkDetailSteps,
  type CompileOptions,
  type CompileResult,
  type Diagnostic,
} from '../network';
import { compileAirside } from '../network/airside';
import { addImplicitGarages } from '../network/parking';
import { compileDisruptions, DISRUPTION } from '../network/transit';
import {
  operationsPlanSchema,
  type City,
  type Command,
  type HistoryEntry,
  type Patch,
} from '../schema';
import { airportSchema } from '../schema/airport.schema';
import { dispatch } from './commands';
import { applyPatch, diffCity, invertPatch } from './patch';
import type { CommandPatch } from './commands/types';
import type { CommitResult, Editor, EditorWork } from './types';

/** TASK-305: a patch that edits the airport alone recompiles only the airside: nothing else in
 * the compiled city reads the section (architecture section 5.7). */
function airportOnly(patch: Patch): boolean {
  return (
    patch.airport !== undefined &&
    patch.transit === undefined &&
    patch.markingTheme === undefined &&
    !patch.metadata &&
    !Object.keys(patch.set).length &&
    !Object.keys(patch.remove).length
  );
}

function displayOnly(patch: Patch): boolean {
  return (
    patch.markingTheme !== undefined &&
    !patch.metadata &&
    !patch.airport &&
    patch.transit === undefined &&
    patch.nextId === undefined &&
    !Object.keys(patch.set).length &&
    !Object.keys(patch.remove).length
  );
}

/** TASK-489: a patch of the plan's disruptions alone recompiles only them: nothing but
 * `CTransit.disruptions` reads them, and the engine leaves the roads as they are for a compiled city
 * that keeps every other part (`sim/engine.ts` `patch`). */
function disruptionsOnly(patch: Patch): boolean {
  const { transit } = patch;
  return (
    !!transit &&
    transit.disruptions !== undefined &&
    transit.source === undefined &&
    !Object.keys(transit.set).length &&
    !Object.keys(transit.remove).length &&
    patch.airport === undefined &&
    patch.markingTheme === undefined &&
    patch.nextId === undefined &&
    !patch.metadata &&
    !Object.keys(patch.set).length &&
    !Object.keys(patch.remove).length
  );
}

/** `precompiled`, when given, is `compile(initialCity)` already done by the caller (TASK-198:
 * the landing city compiles once on load); it is used unless implicit garages change the city. */
export function createEditor(initialCity: City, precompiled?: CompileResult): Editor {
  const materialized = { ...initialCity, parking: { ...initialCity.parking } };
  addImplicitGarages(materialized);
  const changed = materialized.nextId !== initialCity.nextId;
  if (changed) initialCity = materialized;
  // TASK-523: a city compiled by detail (a large place) is compiled again with the same detail.
  const detail = precompiled?.ok ? precompiled.compiled.detail : undefined;
  const initial =
    precompiled && !changed
      ? precompiled
      : compile(initialCity, undefined, detail ? { detail } : {});
  if (!initial.ok) {
    throw new Error(
      `Cannot edit invalid city: ${initial.diagnostics.map(({ message }) => message).join('; ')}`,
    );
  }

  let city = initialCity;
  let compiled = initial.compiled;
  let diagnostics = initial.diagnostics;
  let history: readonly HistoryEntry[] = [];
  const redoStack: HistoryEntry[] = [];

  /** Track 4: the city became `applyPatch(city, patch)` (`EditorWork`'s mirror follows it). */
  const listeners = new Set<(patch: Patch, version: number) => void>();
  function become(candidate: City, patch: Patch) {
    city = candidate;
    for (const listener of listeners) listener(patch, candidate.version);
  }

  /** A commit, its whole compile yielded (`run` compiles here, `runWith` in `EditorWork`). */
  function* commitSteps(patch: Patch, warnings: Diagnostic[] = []): Steps<CommitResult> {
    const candidate = applyPatch(city, patch);
    if (displayOnly(patch)) {
      become(candidate, patch);
      return { ok: true, city, compiled, diagnostics };
    }
    candidate.version = city.version + 1;
    // TASK-305: an airport edit must leave a section the project schema accepts.
    if (patch.airport) {
      const check = airportSchema.safeParse(candidate.airport);
      if (!check.success)
        return {
          ok: false,
          diagnostics: check.error.issues.map(({ path, message }) => ({
            severity: 'error' as const,
            code: 'airport_invalid',
            refs: path.filter((part) => typeof part === 'string' && part.includes(':')) as string[],
            message: `Airport ${path.join('.')}: ${message}`,
          })),
        };
    }
    // TASK-456: nor may an edit leave a plan the schema refuses; one that cannot be served is fine.
    if (patch.transit) {
      const check = operationsPlanSchema.safeParse(candidate.transit);
      if (!check.success)
        return {
          ok: false,
          diagnostics: check.error.issues.map(({ path, message }) => ({
            severity: 'error' as const,
            code: 'transit_invalid',
            refs: path.filter((part) => typeof part === 'string' && part.includes(':')) as string[],
            message: `Operations plan ${path.join('.')}: ${message}`,
          })),
        };
    }
    if (airportOnly(patch)) {
      become(candidate, patch);
      compiled = {
        ...compiled,
        version: candidate.version,
        airside: compileAirside(candidate.airport!, candidate, compiled),
      };
      return { ok: true, city, compiled, diagnostics: [...diagnostics, ...warnings] };
    }
    if (disruptionsOnly(patch) && compiled.transit && candidate.transit) {
      const fresh: Diagnostic[] = [];
      const disruptions = compileDisruptions(
        candidate,
        candidate.transit,
        compiled.transit.index,
        fresh,
      );
      become(candidate, patch);
      compiled = {
        ...compiled,
        version: candidate.version,
        transit: { ...compiled.transit, disruptions },
      };
      diagnostics = [
        ...diagnostics.filter(
          (d) => !(d.code === 'transit_missing_ref' && d.message.startsWith(DISRUPTION)),
        ),
        ...fresh,
      ];
      return { ok: true, city, compiled, diagnostics: [...diagnostics, ...warnings] };
    }
    // TASK-523: an edit keeps the walk detail the city has.
    const result = (yield {
      kind: 'compile',
      candidate,
      patch,
      options: { detail: compiled.detail },
    }) as CompileResult;
    if (!result.ok) return result;
    become(candidate, patch);
    compiled = result.compiled;
    diagnostics = result.diagnostics;
    return { ok: true, city, compiled, diagnostics: [...result.diagnostics, ...warnings] };
  }

  return {
    get city() {
      return city;
    },
    get compiled() {
      return compiled;
    },
    get canUndoDisplayOnly() {
      return Boolean(history.at(-1) && displayOnly(history.at(-1)!.inverse));
    },
    get canRedoDisplayOnly() {
      return Boolean(redoStack.at(-1) && displayOnly(redoStack.at(-1)!.patch));
    },
    get history() {
      return history;
    },
    get canUndo() {
      return history.length > 0;
    },
    get canRedo() {
      return redoStack.length > 0;
    },
    moveDetail(detail) {
      compiled = withWalkDetail(city, compiled, detail);
      return compiled;
    },
    *moveDetailSteps(detail) {
      const from = compiled;
      const next = yield* withWalkDetailSteps(city, from, detail);
      if (compiled !== from) return null;
      compiled = next;
      return compiled;
    },
    apply: (command) => run(applySteps(command)),
    undo: () => run(undoSteps()),
    redo: () => run(redoSteps()),
    applyWith: (command, work) => runWith(applySteps(command), work),
    undoWith: (work) => runWith(undoSteps(), work),
    redoWith: (work) => runWith(redoSteps(), work),
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  function* applySteps(command: Command): Steps<CommitResult> {
    const { warnings, ...requested } = (yield { kind: 'patch', command }) as CommandPatch;
    const draft = applyPatch(city, requested);
    const materialized = { ...draft, parking: { ...draft.parking } };
    addImplicitGarages(materialized);
    const patch = materialized.nextId === draft.nextId ? requested : diffCity(city, materialized);
    const inverse = invertPatch(city, patch);
    const result = yield* commitSteps(patch, warnings);
    if (result.ok) {
      const label = command.kind === 'batch' ? command.label : command.kind;
      history = [...history, { label, patch, inverse, version: city.version }];
      redoStack.length = 0;
    }
    return result;
  }
  function* undoSteps(): Steps<CommitResult | null> {
    const entry = history.at(-1);
    if (!entry) return null;
    const result = yield* commitSteps(entry.inverse);
    if (result.ok) {
      history = history.slice(0, -1);
      redoStack.push(entry);
    }
    return result;
  }
  function* redoSteps(): Steps<CommitResult | null> {
    const entry = redoStack.at(-1);
    if (!entry) return null;
    const result = yield* commitSteps(entry.patch);
    if (result.ok) {
      redoStack.pop();
      history = [...history, entry];
    }
    return result;
  }
  /** Here: the command's patch and the compile on this thread, as before Track 4. */
  function run<T>(steps: Steps<T>): T {
    for (let next = steps.next(); ;) {
      if (next.done) return next.value;
      const step = next.value;
      next = steps.next(
        step.kind === 'patch'
          ? dispatch(city, step.command)
          : compile(step.candidate, undefined, step.options),
      );
    }
  }
  /** Elsewhere: `work` makes the command's patch and compiles on its copy of the city. The
   * store runs one edit at a time, so the city does not change while `work` runs. */
  async function runWith<T>(steps: Steps<T>, work: EditorWork): Promise<T> {
    for (let next = steps.next(); ;) {
      if (next.done) return next.value;
      const step = next.value;
      next = steps.next(
        step.kind === 'patch'
          ? await work.patch(step.command)
          : await work.compile(step.patch, step.candidate, step.options),
      );
    }
  }
}

/** Track 4: an edit's costly steps, yielded by the steps of `apply`, `undo` and `redo`. */
type Step =
  | { kind: 'patch'; command: Command }
  | { kind: 'compile'; candidate: City; patch: Patch; options: CompileOptions };
type Steps<T> = Generator<Step, T, CommandPatch | CompileResult>;
