/** The place files there are, and the models beside them. Of each file the page knows its area alone until
 * somebody comes near. */
import { readPlace } from './read';
import type { Entry, LonLat, Place } from './types';

export interface PlaceFile {
  area: LonLat[];
  /** Undefined for a file that cannot be read, with the reason in the console. */
  load(): Promise<Place | undefined>;
}

/** On the server of whoever works on a place (`npm run dev`) what is only proposed is drawn too, and before
 * what was accepted: to be looked at. The card says that nobody reviewed it. */
export const withProposed = (place: Place): Place => ({
  ...place,
  entries: place.entries.map((entry) =>
    entry.history.state === 'proposed'
      ? ({ ...entry, history: { ...entry.history, state: 'accepted' } } as Entry)
      : entry,
  ),
});

const areas = import.meta.glob<LonLat[]>('./files/*.json', { import: 'area', eager: true });
const texts = import.meta.glob<string>('./files/*.json', { query: '?raw', import: 'default' });
// Vite reads these words themselves: nothing may be spread in here.
const models = import.meta.glob<string>('./files/*.glb', {
  query: '?url',
  import: 'default',
  eager: true,
});

export const placeFiles: PlaceFile[] = Object.entries(areas).map(([path, area]) => {
  let read: Promise<Place | undefined> | undefined;
  return {
    area,
    load: () =>
      (read ??= texts[path]!()
        .then(readPlace, (error: unknown) => ({ ok: false as const, errors: [String(error)] }))
        .then((file) => {
          if (file.ok) return import.meta.env.DEV ? withProposed(file.place) : file.place;
          console.warn('place file', path, file.errors);
          return undefined;
        })),
  };
});
export const modelUrl = (file: string): string | undefined => models[`./files/${file}`];
