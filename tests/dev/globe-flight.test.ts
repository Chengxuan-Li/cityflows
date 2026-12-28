// Prototype (not for main): the camera's flight to a place (dev/globe/flight.ts).
import { describe, expect, it } from 'vitest';
import { flightPath } from '../../dev/globe/flight';

const far = { lon: 7.6, lat: 48, distance: 9e6, pitch: 90, bearing: 0 };
const street = { lon: 7.8522, lat: 47.9959, distance: 900, pitch: 38, bearing: 20 };
const shares = Array.from({ length: 201 }, (_, i) => i / 200);

describe('the flight to a place', () => {
  it('begins where the camera is and ends at the place', () => {
    const { at } = flightPath(far, street);
    expect(at(0).distance).toBeCloseTo(far.distance, 3);
    expect(at(0).lon).toBeCloseTo(far.lon, 9);
    expect(at(1)).toEqual(street);
  });

  it('comes down without a jump: the picture changes by little in a frame', () => {
    const { at, ms } = flightPath(far, street);
    expect(ms).toBeGreaterThan(3000);
    const frames = Math.round(ms / 16);
    for (let i = 1; i <= frames; i++) {
      const a = at((i - 1) / frames),
        b = at(i / frames);
      expect(Math.abs(Math.log(b.distance / a.distance))).toBeLessThan(0.06);
      const metres = Math.hypot((b.lon - a.lon) * 74_500, (b.lat - a.lat) * 111_320);
      expect(metres / b.distance).toBeLessThan(0.06);
    }
  });

  it('rises between two streets that are far apart, and not between two next to each other', () => {
    const tokyo = { ...street, lon: 139.767, lat: 35.681 };
    const high = Math.max(...shares.map((s) => flightPath(street, tokyo).at(s).distance));
    expect(high).toBeGreaterThan(2e6);
    const next = { ...street, lon: street.lon + 0.002 };
    expect(Math.max(...shares.map((s) => flightPath(street, next).at(s).distance))).toBeLessThan(
      901,
    );
  });

  it('takes the shorter way over the antimeridian', () => {
    const fiji = { ...street, lon: 178.4, lat: -18.1 },
      samoa = { ...street, lon: -171.8, lat: -13.8 };
    for (const s of shares) {
      const { lon } = flightPath(fiji, samoa).at(s);
      expect(Math.abs(lon)).toBeGreaterThan(171);
      expect(Math.abs(lon)).toBeLessThanOrEqual(180);
    }
  });
});
