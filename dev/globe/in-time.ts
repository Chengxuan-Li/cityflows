// Prototype (not for main): waits for something no longer than it is worth.

/** What `work` gives, or `otherwise` when it fails or takes longer than `ms`: its signal is aborted
 * then. The browser's store can be locked by another worker for as long as that one is busy, and is
 * only ever a shortcut. */
export function inTime<T>(
  work: (signal: AbortSignal) => Promise<T>,
  ms: number,
  otherwise: T,
): Promise<T> {
  return new Promise((resolve) => {
    const ending = new AbortController();
    const end = (value: T) => {
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      resolve(otherwise);
      ending.abort();
    }, ms);
    work(ending.signal).then(end, () => end(otherwise));
  });
}
