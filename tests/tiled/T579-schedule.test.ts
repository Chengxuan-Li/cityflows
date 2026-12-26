import { describe, expect, it } from 'vitest';
import {
  airportSchedules,
  frankfurtSchedule,
  generateFlightSchedule,
} from '../../src/demand/flight-schedule';
import { aircraftTypes } from '../../src/schema/aircraft';
import {
  airportRunwayConcepts,
  createRunwayChooser,
  demonstratedCrosswindKt,
} from '../../src/sim/runway-configuration';

// TASK-579: Frankfurt's day: its volume, the night curfew 23:00 to 05:00, a hub's long-haul share,
// and its runway use (westerly by day, closed in the curfew, easterly as the wind's alternative).

const dayS = 86_400;
const curfew = (s: number) => {
  const t = ((s % dayS) + dayS) % dayS;
  return t >= 23 * 3600 || t < 5 * 3600;
};
// Stands like the mapped airport's (A2 unit z11-1072-694): contact up to code E, remote to F.
const stands = [
  { kind: 'contact' as const, code: 'C' as const, count: 50 },
  { kind: 'contact' as const, code: 'E' as const, count: 14 },
  { kind: 'remote' as const, code: 'C' as const, count: 150 },
  { kind: 'remote' as const, code: 'E' as const, count: 30 },
  { kind: 'remote' as const, code: 'F' as const, count: 22 },
  { kind: 'maintenance' as const, code: 'D' as const, count: 20 },
];

describe('the EDDF schedule', () => {
  const flights = generateFlightSchedule({ ...frankfurtSchedule, stands, runwayCount: 4 }, 1);
  const movements = flights.flatMap((f) =>
    [f.arrivalS, f.departureS].filter((s) => s >= 0 && s < dayS).map((s) => ({ s, f })),
  );

  it('is the airport profile for EDDF', () => {
    expect(airportSchedules.EDDF).toBe(frankfurtSchedule);
  });

  it('has the day profile volume, none in the curfew', () => {
    expect(movements.length).toBeGreaterThanOrEqual(frankfurtSchedule.dailyMovements - 2);
    expect(movements.length).toBeLessThanOrEqual(frankfurtSchedule.dailyMovements + 2);
    expect(movements.filter(({ s }) => curfew(s))).toEqual([]);
    // The banks: the 07:00 hour busier than the 05:00 hour, which opens the day.
    const inHour = (h: number) => movements.filter(({ s }) => Math.floor(s / 3600) === h).length;
    expect(inHour(5)).toBeGreaterThan(0);
    expect(inHour(7)).toBeGreaterThan(inHour(5));
  });

  it('is a hub mix: mostly narrowbodies, a long-haul share, A380s and 747-8s', () => {
    const classOf = new Map(aircraftTypes.map((t) => [t.id, t.class]));
    const share = (pred: (c: string) => boolean) =>
      movements.filter(({ f }) => pred(classOf.get(f.typeId)!)).length / movements.length;
    expect(share((c) => c === 'narrowbody')).toBeGreaterThan(0.45);
    const longHaul = share((c) => c === 'widebody' || c === 'double_decker');
    expect(longHaul).toBeGreaterThan(0.15);
    expect(longHaul).toBeLessThan(0.35);
    const types = new Set(movements.map(({ f }) => f.typeId));
    for (const t of ['A20N', 'A21N', 'B738', 'A359', 'B789', 'B748', 'B77W', 'A388', 'CRJ9'])
      expect(types).toContain(t);
  });
});

describe('the EDDF runway use', () => {
  const heading = (deg: number) => ((deg - 90) * Math.PI) / 180;
  const ends = [
    ['07L', 69.6],
    ['25R', 249.6],
    ['07C', 69.6],
    ['25C', 249.6],
    ['07R', 69.6],
    ['25L', 249.6],
    ['18', 179.6],
    ['36', 359.6],
  ].map(([designator, deg]) => ({
    designator: designator as string,
    headingRad: heading(deg as number),
  }));
  const chooser = createRunwayChooser({
    ends,
    ...airportRunwayConcepts.EDDF,
    crosswindLimitsKt: { A20N: demonstratedCrosswindKt.A20N! },
  });

  it('lands on 25R, 25C, 25L and departs 25C, 25L and 18 in the westerly flow', () => {
    const west = chooser.choose(12 * 3600, { fromDeg: 240, speedKt: 8 })!;
    expect(west.id).toBe('west');
    expect(west.arrivalEnds).toEqual(['25R', '25C', '25L']);
    expect(west.departureEnds).toEqual(['25C', '25L', '18']);
  });
  it('turns easterly in an east wind, 18 still for departures', () => {
    const east = chooser.choose(12 * 3600, { fromDeg: 70, speedKt: 12 })!;
    expect(east.id).toBe('east');
    expect(east.departureEnds).toContain('18');
    expect(east.arrivalEnds).not.toContain('18');
  });
  it('closes in the curfew', () => {
    expect(chooser.choose(2 * 3600, { fromDeg: 240, speedKt: 8 })).toBeNull();
    expect(chooser.choose(23.5 * 3600, { fromDeg: 240, speedKt: 8 })).toBeNull();
    expect(chooser.choose(5 * 3600, { fromDeg: 240, speedKt: 8 })!.id).toBe('west');
  });
});
