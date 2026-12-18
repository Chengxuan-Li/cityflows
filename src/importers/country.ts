import type { City } from '../schema';

// Approximate offline boxes, not political boundaries. More specific boxes come first.
const boxes = [
  ['ch', 5.95, 45.82, 10.5, 47.81],
  ['de', 5.87, 47.27, 15.04, 55.06],
  ['gb', -5.85, 49.9, 1.8, 55.8],
  ['gb', -8.7, 54.8, -0.5, 61],
  ['gb', -8.2, 54, -5.4, 55.4],
  ['us', -125, 24, -82, 49.1],
  ['us', -82, 24, -66, 43.5],
  ['us', -71.1, 43.5, -66.8, 47.5],
  ['us', -180, 51, -130, 72],
  ['us', -161, 18, -154, 23],
  // TASK-565: France, Japan and Singapore, for the Generation lab's towns (`citygen/xml.ts`); the
  // last Singapore box is the sea east of it, where its stand-in origin lies.
  ['fr', -5.2, 43.6, 2.5, 49.5],
  ['fr', 2.5, 42.4, 6.4, 49.5],
  ['jp', 138.8, 33, 146, 41.6],
  ['jp', 129.5, 30.9, 138.8, 37],
  ['jp', 139.3, 41.6, 146, 45.6],
  ['jp', 122.9, 24, 131.4, 30.9],
  ['sg', 103.6, 1.2, 104.1, 1.44],
  ['sg', 104.7, 1.6, 105.3, 2.2],
] as const;

/** TASK-565: countries that drive on the left and have no marking theme of their own take the
 * UK's (left-hand, Japan's and Singapore's road markings are British in origin); every other
 * country keeps its location's theme (Germany's, right-hand, for France). */
const LEFT_HAND = new Set<string>(['jp', 'sg']);
export const countryMarkingTheme = (country: City['country']): City['markingTheme'] =>
  country && LEFT_HAND.has(country) ? 'uk' : undefined;

export function geographicCountry(geo: City['geo']): City['country'] {
  if (!geo) return;
  const { lon, lat } = geo.origin;
  return boxes.find(([, w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n)?.[0];
}
