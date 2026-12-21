import { describe, expect, test } from 'vitest';
import { lonLatToUtm, utmToLonLat } from './utm';

// EPSG:32618 to EPSG:4326 by PROJ (pyproj 3.7.2), 2026-12-21.
const fixed: [number, number, number, number][] = [
  [375800, 4699600, -76.5100835126, 42.4387807183],
  [378010, 4700830, -76.4834833866, 42.4502051307],
  [500000, 4700000, -75.0, 42.4523309608],
  [250000, 4500000, -77.9551781059, 40.6130302822],
  [700000, 5000000, -72.4568765102, 45.1251538476],
  [376950.123, 4700000.456, -76.496190208, 42.4425693262],
];

// A degree of latitude is 111 km: 1e-8 degrees is about a millimetre.
describe('T580 UTM 18N', () => {
  test.each(fixed)('%f E %f N', (easting, northing, lon, lat) => {
    const p = utmToLonLat(18, easting, northing);
    expect(Math.abs(p.lon - lon) * 111e3 * Math.cos((lat * Math.PI) / 180)).toBeLessThan(1e-3);
    expect(Math.abs(p.lat - lat) * 111e3).toBeLessThan(1e-3);
    const [e, n] = lonLatToUtm(18, { lon, lat });
    expect(Math.abs(e - easting)).toBeLessThan(1e-3);
    expect(Math.abs(n - northing)).toBeLessThan(1e-3);
  });
});
