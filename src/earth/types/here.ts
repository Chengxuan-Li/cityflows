import { placeAt } from './choose';
import { placeFiles } from './files';
import { typeNamed } from './index';

/** What the types of the place there are called; none where no place has types. */
export const typeNamesAt = (at: { lon: number; lat: number }): string[] =>
  (placeAt(at, placeFiles)?.types ?? []).flatMap(({ type }) => typeNamed(type)?.name ?? []);
