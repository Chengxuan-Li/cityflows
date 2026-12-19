// Work done a little at a time: a generator that yields after each small piece (a feature, a row
// of a grid) and returns its result at the end. The 3D view runs such a build for a few
// milliseconds a frame (`advance`: the crop plants round the camera, crops.ts), so building what
// the camera has come near never holds a frame; tests and one-off callers run it at once
// (`finish`). Nothing a build makes reaches the GPU until it is drawn, so a build dropped half way
// needs no disposal.

export type Steps<T> = Generator<unknown, T, unknown>;

/** Runs `steps` to the end and returns their result. */
export function finish<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Runs `steps` for up to `budgetMs`: their result once they have ended, else undefined. */
export function advance<T>(steps: Steps<T>, budgetMs: number): { value: T } | undefined {
  const start = performance.now();
  for (;;) {
    const step = steps.next();
    if (step.done) return { value: step.value };
    if (performance.now() - start >= budgetMs) return undefined;
  }
}
