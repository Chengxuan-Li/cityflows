/** Place search. One service answers, asked only when the visitor submits, never as they type, and
 * never twice for the same words in a session.
 *
 * The service is Open-Meteo's geocoder over GeoNames. Its terms: no key; for sites that are not
 * commercial; under 10,000 calls a day, 5,000 an hour and 600 a minute, counted by IP address and
 * application, so each visitor's own browser asks; the data is CC BY 4.0, which the page's credits
 * name. Another service needs only another `Ask`. */
import type { Place } from './address';

export interface Found extends Place {
  lat: number;
  lon: number;
}

/** Asks a service for the places of a name, the likeliest first; none is an empty list. */
export type Ask = (words: string, signal?: AbortSignal) => Promise<Found[]>;

const URL_OF_SEARCH = 'https://geocoding-api.open-meteo.com/v1/search';

/** What the page uses of an answer. Everything is checked: it comes from outside. */
interface Row {
  name?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  country_code?: unknown;
  admin1?: unknown;
  feature_code?: unknown;
}

/** The places of an answer: towns and other settlements, or everything when none of it is one. */
export function placesOf(answer: unknown): Found[] {
  const rows = (answer as { results?: unknown } | null)?.results;
  if (!Array.isArray(rows)) return [];
  const all = (rows as Row[]).flatMap((row) => {
    const { name, latitude: lat, longitude: lon, country_code: country, admin1: region } = row;
    if (typeof name !== 'string' || typeof lat !== 'number' || typeof lon !== 'number') return [];
    if (!(Math.abs(lat) <= 85) || !(Math.abs(lon) <= 180)) return [];
    const found: Found = { name, lat, lon };
    if (typeof country === 'string' && /^[A-Za-z]{2}$/.test(country))
      found.country = country.toUpperCase();
    if (typeof region === 'string' && region) found.region = region;
    return [{ found, town: String(row.feature_code ?? '').startsWith('PPL') }];
  });
  const towns = all.filter(({ town }) => town);
  return (towns.length ? towns : all).map(({ found }) => found);
}

export const askOpenMeteo: Ask = async (words, signal) => {
  const query = new URLSearchParams({ name: words, count: '6', language: 'en', format: 'json' });
  const answer = await fetch(`${URL_OF_SEARCH}?${query}`, { signal });
  if (!answer.ok) throw new Error(`The place search answered ${answer.status}`);
  return placesOf(await answer.json());
};

export class PlaceSearch {
  private readonly answers = new Map<string, Promise<Found[]>>();

  constructor(private readonly ask: Ask = askOpenMeteo) {}

  /** The places of what the visitor submitted. A question that failed may be asked again. */
  submit(words: string): Promise<Found[]> {
    const asked = words.replace(/\s+/g, ' ').trim();
    if (asked.length < 2) return Promise.resolve([]);
    const key = asked.toLocaleLowerCase();
    let answer = this.answers.get(key);
    if (!answer) {
      answer = this.ask(asked);
      this.answers.set(key, answer);
      answer.catch(() => this.answers.delete(key));
    }
    return answer;
  }
}

/** Binds a search to its form: `submit` is the only event that asks. Only the last submission's
 * answer is used. */
export function bindSearch(
  form: Pick<HTMLFormElement, 'addEventListener'>,
  words: () => string,
  search: PlaceSearch,
  on: {
    asking(): void;
    found(places: Found[]): void;
    failed(error: unknown): void;
  },
) {
  let last = 0;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const mine = ++last;
    on.asking();
    search.submit(words()).then(
      (places) => mine === last && on.found(places),
      (error: unknown) => mine === last && on.failed(error),
    );
  });
}
