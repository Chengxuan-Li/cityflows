/** TASK-578: the 3D view draws from a copy of the city's source where some unlabelled buildings are
 * garages (`withUnlabelledGarages`). What does not depend on that (trees, lamps, paving, road
 * markings) is computed once per source and shared with the 2D view, so it is asked for by the
 * source the copy was made from: by the copy, Zurich's trees were placed twice (30 s). */
const mapped = new WeakMap<object, object>();

export function copiedFrom(copy: object, source: object) {
  mapped.set(copy, source);
}

/** The source `copy` was made from; any other source is its own. */
export function asMapped<T extends object>(copy: T): T {
  return (mapped.get(copy) as T | undefined) ?? copy;
}
