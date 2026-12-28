// Prototype (not for main): waits for something no longer than it is worth.

/** What a promise gives, or `otherwise` when it takes longer than `ms`. The browser's store can be
 * locked by another worker for as long as that one is busy, and is only ever a shortcut. */
export function inTime<T>(promise: Promise<T>, ms: number, otherwise: T): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(otherwise), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
