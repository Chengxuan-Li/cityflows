import { lonLatToLocal, type GeoReference, type LonLat } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';

// TASK-580: UTM (WGS 84) to longitude and latitude, Snyder's series for the transverse Mercator
// (Map Projections: A Working Manual, USGS Professional Paper 1395, 1987, eqs. 8-9 to 8-25 and
// 3-21, 3-26). Within a zone the series is good to well under a millimetre. NAD83(2011) and WGS 84
// differ by about a metre in New York; the per-building shift search absorbs that, so no datum
// shift is applied.

const a = 6378137;
const f = 1 / 298.257223563;
const e2 = f * (2 - f);
const ep2 = e2 / (1 - e2);
const k0 = 0.9996;
const DEG = 180 / Math.PI;
const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
const m1 = 1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256;

/** The meridian distance from the equator to latitude `phi` (radians), Snyder 3-21. */
function meridian(phi: number) {
  return (
    a *
    (m1 * phi -
      ((3 * e2) / 8 + (3 * e2 ** 2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * phi) +
      ((15 * e2 ** 2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * phi) -
      ((35 * e2 ** 3) / 3072) * Math.sin(6 * phi))
  );
}

const centralMeridian = (zone: number) => -183 + 6 * zone;

/** Easting and northing (metres) in a northern UTM zone to longitude and latitude (degrees). */
export function utmToLonLat(zone: number, easting: number, northing: number): LonLat {
  const x = easting - 500000;
  const mu = northing / k0 / (a * m1);
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const sin = Math.sin(phi1),
    cos = Math.cos(phi1),
    tan = Math.tan(phi1);
  const c1 = ep2 * cos * cos,
    t1 = tan * tan;
  const w = 1 - e2 * sin * sin;
  const n1 = a / Math.sqrt(w),
    r1 = (a * (1 - e2)) / w ** 1.5;
  const d = x / (n1 * k0);
  const lat =
    phi1 -
    ((n1 * tan) / r1) *
      (d ** 2 / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 ** 2 - 9 * ep2) * d ** 4) / 24 +
        ((61 + 90 * t1 + 298 * c1 + 45 * t1 ** 2 - 252 * ep2 - 3 * c1 ** 2) * d ** 6) / 720);
  const lon =
    (d -
      ((1 + 2 * t1 + c1) * d ** 3) / 6 +
      ((5 - 2 * c1 + 28 * t1 - 3 * c1 ** 2 + 8 * ep2 + 24 * t1 ** 2) * d ** 5) / 120) /
    cos;
  return { lon: centralMeridian(zone) + lon * DEG, lat: lat * DEG };
}

/** Longitude and latitude (degrees) to easting and northing in a northern UTM zone, Snyder 8-9
 * and 8-10: the areas' boxes and the tests' round trip. */
export function lonLatToUtm(zone: number, { lon, lat }: LonLat): [number, number] {
  const phi = lat / DEG;
  const sin = Math.sin(phi),
    cos = Math.cos(phi),
    tan = Math.tan(phi);
  const n = a / Math.sqrt(1 - e2 * sin * sin);
  const t = tan * tan,
    c = ep2 * cos * cos;
  const A = ((lon - centralMeridian(zone)) / DEG) * cos;
  const easting =
    500000 +
    k0 *
      n *
      (A + ((1 - t + c) * A ** 3) / 6 + ((5 - 18 * t + t * t + 72 * c - 58 * ep2) * A ** 5) / 120);
  const northing =
    k0 *
    (meridian(phi) +
      n *
        tan *
        (A ** 2 / 2 +
          ((5 - t + 9 * c + 4 * c * c) * A ** 4) / 24 +
          ((61 - 58 * t + t * t + 600 * c - 330 * ep2) * A ** 6) / 720));
  return [easting, northing];
}

/** UTM to the city's local frame (x east, y south). */
export function utmToLocal(
  zone: number,
  ref: GeoReference,
  easting: number,
  northing: number,
): Vec2 {
  return lonLatToLocal(ref, utmToLonLat(zone, easting, northing));
}
