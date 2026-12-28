import { describe, expect, it } from 'vitest';
import { createRandom } from '../geo/random';
import { aircraftTypes } from '../schema/aircraft';
import { aircraftLivery, homes, schemes } from './livery-schemes';

const random = createRandom(7);
const letters = (count: number) =>
  Array.from({ length: count }, () =>
    String.fromCharCode(65 + Math.floor(random.next() * 26)),
  ).join('');
/** Registrations as the simulation writes them, per entry of `homes`. */
const registrations = [
  () => `G-${letters(4)}`,
  () => `HB-${letters(4)}`,
  (i: number) => `N${100 + i}${letters(2)}`,
  () => letters(4),
].map((make) => Array.from({ length: 3000 }, (_, i) => make(i + 1)));

const group = (typeId: string) => {
  const type = aircraftTypes.find((t) => t.id === typeId)!;
  return type.class === 'helicopter' || type.class === 'private' ? type.class : 'airliner';
};

describe('aircraft liveries', () => {
  it('have unique ids and stay within the format', () => {
    expect(new Set(schemes.map((s) => s.id)).size).toBe(schemes.length);
    for (const { id, ...s } of schemes) {
      expect(s.stripes.length, id).toBeLessThanOrEqual(3);
      expect(s.finBands.length, id).toBeLessThanOrEqual(3);
      for (const { up, along } of s.stripes) {
        expect(-1 <= up[0] && up[0] < up[1] && up[1] <= 1, id).toBe(true);
        expect(-0.5 <= along[0] && along[0] < along[1] && along[1] <= 0.5, id).toBe(true);
      }
      for (const band of s.finBands) expect(band.from, id).toBeLessThan(band.to);
      if (s.belly) expect(Math.abs(s.belly.top), id).toBeLessThan(1);
      if (s.rear) expect(Math.abs(s.rear.at), id).toBeLessThan(0.5);
    }
  });

  it('never mix airliners, business jets and helicopters', () => {
    for (const { id, fleets } of schemes)
      expect(new Set(fleets.flatMap((f) => f.types).map(group)).size, id).toBe(1);
  });

  it('come up as often as their weights say, for every type and prefix', () => {
    for (const { id: typeId } of aircraftTypes)
      homes.forEach((home, h) => {
        const weights = new Map<string, number>();
        for (const { id, fleets } of schemes)
          for (const { types, seen } of fleets)
            if (types.includes(typeId) && seen[h]! > 0)
              weights.set(id, (weights.get(id) ?? 0) + seen[h]!);
        const label = `${typeId} ${home}`;
        expect(weights.size, label).toBeGreaterThanOrEqual(3);

        const total = [...weights.values()].reduce((a, b) => a + b);
        const counts = new Map<string, number>();
        for (const registration of registrations[h]!) {
          const { id } = aircraftLivery(registration, typeId);
          counts.set(id, (counts.get(id) ?? 0) + 1);
        }
        for (const id of counts.keys()) expect(weights.has(id), `${label} ${id}`).toBe(true);
        for (const [id, weight] of weights)
          expect(
            Math.abs((counts.get(id) ?? 0) / registrations[h]!.length - weight / total),
            `${label} ${id}`,
          ).toBeLessThan(0.04);
      });
  });

  it('are fixed by registration, and tell a prefix from a first letter', () => {
    expect(aircraftLivery('G-ABCD', 'A20N')).toBe(aircraftLivery('G-ABCD', 'A20N'));
    // Some schemes are seen in the US only; a four-letter registration never flies one.
    for (const { id: typeId } of aircraftTypes)
      for (const letters of registrations[3]!) {
        const { id } = aircraftLivery(`N${letters.slice(1)}`, typeId);
        const { fleets } = schemes.find((s) => s.id === id)!;
        expect(fleets.some((f) => f.types.includes(typeId) && f.seen[3] > 0)).toBe(true);
      }
  });
});
