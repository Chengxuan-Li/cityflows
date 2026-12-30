/** The service that finds places by name. This file is all there is to change to use another one:
 * the page knows `search` and `searchCredits` alone.
 *
 * Now: Open-Meteo's geocoder over GeoNames. Its terms: no key; for sites that are not commercial;
 * under 10,000 calls a day, 5,000 an hour and 600 a minute, counted by IP address and application,
 * so each visitor's own browser asks; the data is CC BY 4.0 and is credited. */
import type { Place } from './address';

export interface Found extends Place {
  /** The areas it lies in, the largest first, without the country. */
  admin: string[];
  lat: number;
  lon: number;
}

/** The places of a name, the one most likely meant first; none is an empty list. */
export type Search = (query: string, signal?: AbortSignal) => Promise<Found[]>;

/** What the service asks to be named by, for the page's footer. */
export const searchCredits = [
  { text: 'Open-Meteo', href: 'https://open-meteo.com/' },
  { text: 'GeoNames', href: 'https://www.geonames.org/' },
  { text: 'CC BY 4.0', href: 'https://creativecommons.org/licenses/by/4.0/' },
];

const ADDRESS = 'https://geocoding-api.open-meteo.com/v1/search';
/** Places given, of the ten asked for. */
const GIVEN = 6;
/** A town of the very name asked for counts as this many times its people, so that Rust comes
 * before Rustenburg, but Rome before a hamlet called Rom. */
const SAME_NAME = 200;
/** A seat of government counts as this many times its people: Cádiz in Spain before Cadiz in the
 * Philippines. */
const SEAT = 2;
/** People of a town that the service has no number for. */
const UNKNOWN_PEOPLE = 300;

/** What is used of an answer. Everything is checked: it comes from outside. */
interface Row {
  name?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  country_code?: unknown;
  admin1?: unknown;
  admin2?: unknown;
  feature_code?: unknown;
  population?: unknown;
}

const plain = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** The places of an answer: towns before other kinds, the larger ones first. */
export function placesOf(answer: unknown, query: string): Found[] {
  const rows = (answer as { results?: unknown } | null)?.results;
  if (!Array.isArray(rows)) return [];
  const asked = plain(query.split(',')[0]!);
  const all = (rows as (Row | null)[]).flatMap((row) => {
    const { name, latitude: lat, longitude: lon, country_code: country } = row ?? {};
    if (typeof name !== 'string' || typeof lat !== 'number' || typeof lon !== 'number') return [];
    if (!(Math.abs(lat) <= 85) || !(Math.abs(lon) <= 180)) return [];
    const admin = [row!.admin1, row!.admin2].filter(
      (area): area is string => typeof area === 'string' && area !== '',
    );
    const found: Found = { name, admin, lat, lon };
    if (admin[0]) found.region = admin[0];
    if (typeof country === 'string' && /^[A-Za-z]{2}$/.test(country))
      found.country = country.toUpperCase();
    const people = typeof row!.population === 'number' ? row!.population : UNKNOWN_PEOPLE;
    // "Freiburg im Breisgau" is a Freiburg, Rustenburg is no Rust.
    const said = plain(name);
    const named = said.startsWith(asked) && !/^[\p{L}\p{N}]/u.test(said.slice(asked.length));
    const kind = typeof row!.feature_code === 'string' ? row!.feature_code : '';
    const weight = people * (named ? SAME_NAME : 1) * (/^PPL[AC]/.test(kind) ? SEAT : 1);
    return [{ found, town: kind.startsWith('PPL'), weight }];
  });
  // The service's own order stands between equals: the sort is stable.
  return all
    .sort((a, b) => Number(b.town) - Number(a.town) || b.weight - a.weight)
    .slice(0, GIVEN)
    .map(({ found }) => found);
}

export const search: Search = async (query, signal) => {
  // Names come in the visitor's language, so that a German's "Rom" is Rome.
  const language = /^[a-z]{2}/.exec(globalThis.navigator?.language ?? '')?.[0] ?? 'en';
  const fields = new URLSearchParams({ name: query, count: '10', language, format: 'json' });
  const answer = await fetch(`${ADDRESS}?${fields}`, { signal });
  if (!answer.ok) throw new Error(`The place search answered ${answer.status}`);
  return placesOf(await answer.json(), query);
};
