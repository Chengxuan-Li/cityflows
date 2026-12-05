import type { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';

/** TASK-454: the train mover the T75 files run on; `T454-t75-stateful.test.ts` runs them again on
 * the other one. */
export const trains =
  (globalThis as { trainMover?: 'stateful' }).trainMover ?? ('timetable' as const);
export const railParams = { ...DEFAULT_SIM_PARAMS, trains };

/** The state hash without the trains', which only the stateful ones have. */
export const roadHash = (engine: ReturnType<typeof createEngine>) => {
  if (trains === 'timetable') return engine.stateHash();
  return JSON.stringify({ ...engine.snapshot(), rail: 0, trips: engine.metrics().trips });
};
