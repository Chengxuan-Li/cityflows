/** The place files there are, read when the page wants them (`places=1`). */
import { readPlace } from './read';
import type { Place } from './types';

const files = import.meta.glob<string>('./files/*.json', { query: '?raw', import: 'default' });

/** All of them. One that cannot be read is left out, with the reason in the console. */
export async function allPlaces(): Promise<Place[]> {
  const read = await Promise.all(
    Object.entries(files).map(async ([path, load]) => {
      const place = await load().then(readPlace, (error: unknown) => ({
        ...{ ok: false as const, errors: [String(error)] },
      }));
      if (!place.ok) console.warn('place file', path, place.errors);
      return place.ok ? [place.place] : [];
    }),
  );
  return read.flat();
}
