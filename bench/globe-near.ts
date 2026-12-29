// Prototype (not for main): what a bench says of the near detail, from the page's own `report().near`
// (dev/globe/tile-plan.ts). Used by globe-journey.mjs.
interface Near {
  tile: string;
  state: string;
  /** Why it failed; of one that is done, the layers it lacks, and why. */
  reason?: string;
}

const states = ['queued', 'building', 'failed', 'no room'];

/** Near details by what became of them: `done` are those with every layer. */
export const nearCounts = (near: readonly Near[]) => {
  const count = (is: (near: Near) => boolean) => near.filter(is).length;
  return {
    done: count(({ state, reason }) => state === 'done' && !reason),
    lacking: count(({ state, reason }) => state === 'done' && !!reason),
    ...Object.fromEntries(states.map((name) => [name, count(({ state }) => state === name)])),
  };
};

/** How many there are, whole, of those that are to be, and each that is not. */
export const nearText = (near?: readonly Near[] | null) =>
  near
    ? [
        `${nearCounts(near).done} of ${near.length}`,
        ...near
          .filter(({ state, reason }) => state !== 'done' || reason)
          .map(({ tile, state, reason }) =>
            state === 'done'
              ? `${tile} done, lacks ${reason}`
              : `${tile} ${state}${reason ? ` (${reason})` : ''}`,
          ),
      ].join(', ')
    : 'unknown';
