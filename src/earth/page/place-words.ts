/** The words for a place, on the page and in what leaves it. Anyone can write a name into a link, and
 * plain words are orders too for an AI agent: a place of a link is told outside the page by its
 * coordinates and its country's code alone. */
import type { Spot } from '../rules';
import type { Place } from './address';

interface At {
  lat: number;
  lon: number;
}

/** The most characters of a name. */
const LONGEST = 60;

/** A text that reads as a place's name, on one line; undefined for any other. */
export function cleanName(text: string | undefined): string | undefined {
  const name = text?.replace(/\s+/g, ' ').trim() ?? '';
  const isName = /^[\p{L}\p{M}\d ()\-'’.,]*$/u.test(name) && /\p{L}/u.test(name);
  return isName && [...name].length <= LONGEST ? name : undefined;
}

export const coordinates = ({ lat, lon }: At) => `${lat.toFixed(3)}, ${lon.toFixed(3)}`;

const landOf = ({ country }: Place) =>
  country && new Intl.DisplayNames('en', { type: 'region' }).of(country);

/** The place with the country the page found for it, where it has none of its own. A view that no one
 * named is a place without a name then: told by its coordinates and that country. */
export function withCodes(
  place: Place | undefined,
  found: Pick<Place, 'country' | 'subdivision'> | undefined,
): Place | undefined {
  if (place?.country || !found?.country) return place;
  return { name: '', ...place, country: found.country, subdivision: found.subdivision };
}

/** The name that may go into a prompt or an issue, if the place has one. */
export const nameToTell = (place: Place | undefined) =>
  place?.fromLink ? undefined : cleanName(place?.name);

/** A place with its region and country, for the page. */
export const label = (place: Place) => {
  const { name, region } = place;
  return [name, region === name ? undefined : region, landOf(place)].filter(Boolean).join(', ');
};

/** A place for the agent's prompt; `at` is the middle of the view. */
export function placeWords(place: Place | undefined, { lat, lon }: At): string {
  const name = nameToTell(place);
  if (place && name) return label({ ...place, name, region: cleanName(place.region) });
  const land = place && landOf(place);
  const where = `the place at latitude ${lat.toFixed(3)}, longitude ${lon.toFixed(3)}`;
  return land ? `${where}, in ${land}` : where;
}

/** A place for the agent's prompt: by its name where the page may tell it, else by its coordinates
 * and its country's code, which the prompt words itself. */
export function placeToTell(place: Place | undefined, { lat, lon }: At): string | Spot {
  const name = nameToTell(place);
  if (place && name) return label({ ...place, name, region: cleanName(place.region) });
  return { lat, lon, country: place?.country };
}
