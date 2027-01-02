/** The page's address: the view and the place it shows, after the `#`, so that a reload or a link
 * opens the same view: `#at=47.99590,7.85220,15.60,-20,60&name=Freiburg&in=DE&region=...`. */
import { cleanName, coordinates } from './place-words';

/** Where the map looks: degrees, the map's zoom, bearing and pitch. */
export interface View {
  lat: number;
  lon: number;
  zoom: number;
  bearing: number;
  pitch: number;
}

/** The place the visitor chose. */
export interface Place {
  name: string;
  /** It came with an address: its texts may be anyone's, and stay on the page (place-words.ts). */
  fromLink?: true;
  /** ISO 3166-1 alpha-2, upper case. */
  country?: string;
  /** The country's subdivision, ISO 3166-2 (`DE-BW`), where the search service knows it. */
  subdivision?: string;
  /** Its name. */
  region?: string;
}

/** The light over a town in the app's scene, where it is not as a new visitor has it. */
export interface SharedLight {
  /** `evening`, `night`, `clock`, or an hour: `17:30`. */
  time?: string;
  weather?: string;
}

export interface Address {
  view: View;
  place?: Place;
  /** The rules where they are not the place's own, as `encodeRules` writes them; not yet checked. */
  rules?: string;
  /** The town opens in the app's own scene (src/earth/scene): a switch while that is tried. */
  scene?: 'app';
  light?: SharedLight;
  /** The ground has its heights (terrain.ts): a switch while that is tried. */
  terrain?: true;
  /** What is said of single places is drawn (../places): a switch while that is tried. */
  places?: true;
}

/** Whether an address has that switch, also one that names no view: `#scene=app`. */
export const wantsScene = (hash: string) =>
  new URLSearchParams(hash.replace(/^#/, '')).get('scene') === 'app';

/** The light an address names, one word each; which words there are, the scene knows. */
export function lightOf(hash: string): SharedLight | undefined {
  const fields = new URLSearchParams(hash.replace(/^#/, ''));
  const time = /^(?:[a-z]{3,8}|[0-2]\d:[0-5]\d)$/.exec(fields.get('time') ?? '')?.[0];
  const weather = /^[a-zA-Z]{3,12}$/.exec(fields.get('weather') ?? '')?.[0];
  if (time || weather) return { ...(time && { time }), ...(weather && { weather }) };
}

/** The same for `terrain=1`. */
export const wantsTerrain = (hash: string) =>
  new URLSearchParams(hash.replace(/^#/, '')).get('terrain') === '1';

/** The same for `places=1`. */
export const wantsPlaces = (hash: string) =>
  new URLSearchParams(hash.replace(/^#/, '')).get('places') === '1';

export const MAX_PITCH = 82;
export const MAX_ZOOM = 21;

const limits = [
  [-85.0511, 85.0511],
  [-180, 180],
  [0, MAX_ZOOM],
  [-180, 180],
  [0, MAX_PITCH],
] as const;

/** Reads the part of an address after `#`; undefined when it holds no view that can be shown. What
 * it holds was typed or sent by anyone: numbers are checked, and a text that is no name is left out. */
export function readAddress(hash: string): Address | undefined {
  const fields = new URLSearchParams(hash.replace(/^#/, ''));
  const text = fields.get('at')?.split(',') ?? [];
  const at = text.map((part) => (part.trim() === '' ? NaN : Number(part)));
  if (at.length !== limits.length) return;
  if (!limits.every(([least, most], i) => at[i]! >= least && at[i]! <= most)) return;
  const [lat, lon, zoom, bearing, pitch] = at as [number, number, number, number, number];
  const view = { lat, lon, zoom, bearing, pitch };
  const rules = fields.get('r') || undefined;
  const name = fields.get('name')?.trim();
  if (!name) return { view, rules };
  const place: Place = { name: cleanName(name) ?? coordinates(view), fromLink: true };
  const code = /^([A-Z]{2})(-[A-Z0-9]{1,3})?$/.exec(fields.get('in') ?? '');
  if (code) place.country = code[1];
  if (code?.[2]) place.subdivision = code[0];
  const region = cleanName(fields.get('region') ?? undefined);
  if (region) place.region = region;
  return { view, place, rules };
}

/** Degrees as the address holds them: -180 to 180, however often the map was turned round. */
const turned = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

export function writeAddress(address: Address): string {
  const { view, place, rules, scene, light, terrain, places } = address;
  const at = [
    view.lat.toFixed(5),
    turned(view.lon).toFixed(5),
    view.zoom.toFixed(2),
    turned(view.bearing).toFixed(0),
    view.pitch.toFixed(0),
  ];
  let text = `#at=${at.join(',')}`;
  const add = (key: string, value?: string) => {
    if (value) text += `&${key}=${encodeURIComponent(value)}`;
  };
  add('name', place?.name);
  if (place) {
    add('in', place.subdivision ?? place.country);
    add('region', place.region);
  }
  add('r', rules);
  add('scene', scene);
  add('time', light?.time);
  add('weather', light?.weather);
  add('terrain', terrain && '1');
  add('places', places && '1');
  return text;
}
