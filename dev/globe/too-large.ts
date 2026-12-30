// Prototype (not for main): the error of a file that is sound, and comes to more than its reader has room for.
// Whoever bakes one tells that apart from a fault (bake-pack.ts): the page builds such a tile itself.

export class TooLarge extends Error {}

/** Whether that is why something failed, also where it was told on as another error. */
export const isTooLarge = (error: unknown): boolean =>
  error instanceof TooLarge || (error instanceof Error && isTooLarge(error.cause));
