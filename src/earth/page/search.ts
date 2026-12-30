/** The search box. The service (place-service.ts) is asked only when the visitor submits, never as
 * they type, and never twice for the same words in a session. */
import type { Found, Search } from './place-service';

/** The same search, which remembers its answers. One that failed or was given up is forgotten: at
 * once, so that the same words asked next, in the same moment, are asked anew. */
export function remembering(search: Search): Search {
  const answers = new Map<string, Promise<Found[]>>();
  return (query, signal) => {
    const key = query.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
    // The service knows no name of one letter.
    if (key.length < 2) return Promise.resolve([]);
    const known = answers.get(key);
    if (known) return known;
    const answer = search(query.replace(/\s+/g, ' ').trim(), signal);
    answers.set(key, answer);
    const forget = () => {
      if (answers.get(key) === answer) answers.delete(key);
    };
    signal?.addEventListener('abort', forget);
    answer.then(() => signal?.removeEventListener('abort', forget), forget);
    return answer;
  };
}

/** Binds a search to its form: `submit` is the only event that asks. A new submission gives up the
 * one before. */
export function bindSearch(
  form: Pick<HTMLFormElement, 'addEventListener'>,
  words: () => string,
  search: Search,
  on: {
    asking(): void;
    found(places: Found[]): void;
    failed(error: unknown): void;
  },
) {
  let last: AbortController | undefined;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    last?.abort();
    const { signal } = (last = new AbortController());
    on.asking();
    search(words(), signal).then(
      (places) => {
        if (!signal.aborted) on.found(places);
      },
      (error: unknown) => {
        if (!signal.aborted) on.failed(error);
      },
    );
  });
}
