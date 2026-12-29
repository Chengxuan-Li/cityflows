import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DAY,
  dayTrips,
  hourlyShares,
  MID_CAR_WEEKDAY,
  MID_CAR_WEEKDAY_QUARTERS,
  MID_DAY,
  PEAK_DAY,
} from '../../src/demand/day';
import type { DemandPlace } from '../../src/demand/regional';
import { createRandom } from '../../src/geo/random';

// TASK-718 (docs/decisions/2026-12-29-morning-peak.md): the A2 day's car departures by MiD's
// weekday car profile.

/** TASK-587's plain region of 40 km (T587, T590): 2,000 places, 20,000 persons. */
function region() {
  const r = createRandom(5);
  const kinds = ['residential', 'work', 'retail', 'school', 'other'] as const;
  const places: DemandPlace[] = Array.from({ length: 2000 }, (_, i) => ({
    id: `p:${i}`,
    kind: kinds[i % 5]!,
    centroid: { x: r.uniform(0, 40000), y: r.uniform(0, 40000) },
    population: 100,
    jobs: 50,
    attraction: 10,
  }));
  const persons = Array.from({ length: 20000 }, (_, i) => ({
    id: `person:${i}`,
    homePlaceId: `p:${5 * (i % 400)}`,
    workPlaceId: `p:${5 * ((i * 7) % 400) + 1}`,
  }));
  return { places, persons };
}

const correlation = (a: readonly number[], b: readonly number[]) => {
  const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;
  const [ma, mb] = [mean(a), mean(b)];
  let [num, da, db] = [0, 0, 0];
  a.forEach((x, i) => {
    num += (x - ma) * (b[i]! - mb);
    da += (x - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  });
  return num / Math.sqrt(da * db);
};
const sum = (v: readonly number[]) => v.reduce((a, b) => a + b, 0);

describe('TASK-718 the morning peak by MiD', () => {
  it("T718-profile MiD's weekday car profile: hours and quarters, and the survey's start-time bands", () => {
    expect(MID_CAR_WEEKDAY_QUARTERS).toHaveLength(96);
    expect(sum(MID_CAR_WEEKDAY_QUARTERS)).toBeCloseTo(100, 6);
    expect(MID_CAR_WEEKDAY).toHaveLength(24);
    MID_CAR_WEEKDAY.forEach((v, h) =>
      expect(v).toBeCloseTo(sum(MID_CAR_WEEKDAY_QUARTERS.slice(4 * h, 4 * h + 4)), 9),
    );
    // MiD 2023 Tabellenband, Tabelle A W7, "MIV (Fahrer)" (all days), moved to the weekday by
    // Tabelle B W7 (all modes, Monday to Friday against all days): 5-8, 8-10, 10-13, 13-16,
    // 16-19, 19-22, 22-5 o'clock.
    const bands = [15.4, 12.2, 17.3, 22.4, 22.4, 8.1, 2.0];
    const edges = [5, 8, 10, 13, 16, 19, 22, 29];
    bands.forEach((share, i) => {
      let v = 0;
      for (let h = edges[i]!; h < edges[i + 1]!; h++) v += MID_CAR_WEEKDAY[h % 24]!;
      expect(Math.abs(v - share)).toBeLessThan(1.5);
    });
    // The morning's hour is 07:00 to 08:00, the day's is 16:00 to 17:00.
    expect(MID_CAR_WEEKDAY.indexOf(Math.max(...MID_CAR_WEEKDAY.slice(0, 12)))).toBe(7);
    expect(MID_CAR_WEEKDAY.indexOf(Math.max(...MID_CAR_WEEKDAY))).toBe(16);
  });

  it('T718-day the generated day follows the profile; the persons and their trips are as before', () => {
    expect(DEFAULT_DAY).toBe(MID_DAY);
    const { places, persons } = region();
    const day = dayTrips(places, persons, () => true, 1);
    const peak = dayTrips(places, persons, () => true, 1, PEAK_DAY);
    // The same persons make nearly as many trips (a tour fits the day or not by its times).
    expect(Math.abs(day.length / peak.length - 1)).toBeLessThan(0.01);
    const shares = hourlyShares(day.map((t) => t.departS)).map((v) => 100 * v);
    shares.forEach((v, h) => expect(Math.abs(v - MID_CAR_WEEKDAY[h]!)).toBeLessThan(1.5));
    expect(correlation(shares, MID_CAR_WEEKDAY)).toBeGreaterThan(0.97);
    // The morning's busiest hour is 07:00 to 08:00, under 10 % (TASK-590's day: over 12 %); the
    // afternoon's peak beats it; the night stays low.
    const morning = shares.slice(0, 12);
    expect(morning.indexOf(Math.max(...morning))).toBe(7);
    expect(shares[7]).toBeLessThan(10);
    expect(Math.max(...shares.slice(14, 19))).toBeGreaterThan(shares[7]!);
    expect(sum(shares.slice(0, 5))).toBeLessThan(1.5);
    expect(sum(shares.slice(22, 24))).toBeLessThan(3);
    // A person's day is still the person's alone.
    const alone = dayTrips(places, [persons[77]!], () => true, 1);
    expect(alone).toEqual(day.filter((t) => t.personId === persons[77]!.id));
  });
});
