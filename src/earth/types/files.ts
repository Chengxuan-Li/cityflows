/** The files of the library and of the places: whoever adds one changes no code. */
import type { PlaceTypes } from './choose';
import type { TypeFile } from './read';

const contents = <T>(files: Record<string, T>): T[] =>
  Object.keys(files)
    .sort()
    .map((path) => files[path]!);

export const typeFiles = contents(
  import.meta.glob<TypeFile>('./library/*.json', { eager: true, import: 'default' }),
);
export const placeFiles = contents(
  import.meta.glob<PlaceTypes>('./places/*.json', { eager: true, import: 'default' }),
);
