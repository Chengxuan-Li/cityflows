import { describe, expect, test } from 'vitest';
import {
  frankfurtSchedule,
  generateFlightSchedule,
  type ScheduledFlight,
} from '../../src/demand/flight-schedule';
import { syntheticAirport } from '../../src/fixtures/synthetic-airport';
import { compile } from '../../src/network';
import { createAircraftFleet } from '../../src/sim/aircraft';
import { createFlightOperations } from '../../src/sim/flight-operations';

// TASK-715 (docs/decisions/2026-12-28-fra-ground.md): Frankfurt's permitted late movements in the
// curfew (`curfewLate`): a few overnight arrivals planned before 23:00 land late, up to 24:00, and
// now and then a departure goes late. Their planned times stay; the rest of the day is the same.

const hourS = 3600;
const dayS = 24 * hourS;
const stands = [
  { kind: 'contact' as const, code: 'C' as const, count: 50 },
  { kind: 'contact' as const, code: 'E' as const, count: 14 },
  { kind: 'remote' as const, code: 'C' as const, count: 150 },
  { kind: 'remote' as const, code: 'E' as const, count: 30 },
  { kind: 'remote' as const, code: 'F' as const, count: 22 },
  { kind: 'maintenance' as const, code: 'D' as const, count: 20 },
];
const day = (seed: number, late = true) =>
  generateFlightSchedule(
    {
      ...frankfurtSchedule,
      ...(late ? {} : { curfewLate: undefined }),
      stands,
      runwayCount: 4,
    },
    seed,
  );

describe("the EDDF schedule's late movements", () => {
  for (const seed of [1, 2, 3]) {
    test(`seed ${seed}: four late overnight arrivals and a late departure, in 23:00 to 24:00`, () => {
      const flights = day(seed);
      const arrivals = flights.filter((f) => f.arrivalLateS !== undefined);
      const departures = flights.filter((f) => f.departureLateS !== undefined);
      expect(arrivals).toHaveLength(4);
      expect(departures).toHaveLength(1);
      for (const f of arrivals) {
        expect(f.overnight).toBe(true);
        expect(f.departureS).toBeGreaterThanOrEqual(dayS);
        expect(f.arrivalS).toBeGreaterThanOrEqual(22 * hourS);
        expect(f.arrivalS).toBeLessThan(23 * hourS);
        const atS = f.arrivalS + f.arrivalLateS!;
        expect(atS).toBeGreaterThanOrEqual(23 * hourS + 5 * 60 - 1);
        expect(atS).toBeLessThanOrEqual(24 * hourS - 10 * 60 + 1);
        expect(f.arrivalLateS).toBeGreaterThanOrEqual(15 * 60 - 1);
      }
      for (const f of departures) {
        expect(f.overnight).toBe(false);
        expect(f.departureS).toBeGreaterThanOrEqual(22 * hourS);
        expect(f.departureS).toBeLessThan(23 * hourS);
        const atS = f.departureS + f.departureLateS!;
        expect(atS).toBeGreaterThanOrEqual(23 * hourS - 1);
        expect(atS).toBeLessThanOrEqual(23.5 * hourS + 1);
      }
    });
  }

  test('leaves every other flight as it was, and is the same for the same seed', () => {
    const plain = (f: ScheduledFlight) => {
      const rest = { ...f };
      delete rest.arrivalLateS;
      delete rest.departureLateS;
      return rest;
    };
    expect(day(2).map(plain)).toEqual(day(2, false));
    expect(day(2)).toEqual(day(2));
    expect(day(2)).not.toEqual(day(3));
  });
});

describe('late movements in a curfew', () => {
  // The synthetic airport's runway 27, closed from 22:00 to 06:00.
  const fleetWithCurfew = () => {
    const result = compile(syntheticAirport());
    if (!result.ok || !result.compiled.airside) throw new Error('Synthetic airport must compile');
    return createAircraftFleet(result.compiled.airside, 1);
  };
  const runways = {
    configurations: [{ id: 'west', arrivalEnds: ['27'], departureEnds: ['27'] }],
    concepts: [
      { startS: 6 * hourS, endS: 22 * hourS, configurationId: 'west' },
      { startS: 22 * hourS, endS: 6 * hourS, configurationId: null },
    ],
  };
  const flight = (overrides: Partial<ScheduledFlight>): ScheduledFlight => ({
    id: 'flight:1',
    typeId: 'E190',
    arrivalS: 20 * hourS,
    departureS: 21.5 * hourS,
    standKind: 'contact',
    standCode: 'C',
    overnight: false,
    maintenance: false,
    irregularTow: false,
    ...overrides,
  });
  const run = (schedule: ScheduledFlight[]) => {
    const fleet = fleetWithCurfew();
    const operations = createFlightOperations(fleet, 1, 19 * hourS, schedule, { runways });
    for (let t = 19 * hourS; t <= 23.5 * hourS; t++) {
      operations.step(t);
      fleet.step(t);
    }
    const board = operations.board(23.5 * hourS);
    return { board, transitions: fleet.runwayTransitions(), metrics: operations.metrics() };
  };

  test('a late arrival planned before the curfew lands in it; the runway closes after', () => {
    const { board, transitions } = run([
      flight({
        arrivalS: 21.75 * hourS,
        arrivalLateS: 2400,
        departureS: dayS + 7 * hourS,
        overnight: true,
      }),
    ]);
    const arrival = board.arrivals[0]!;
    expect(arrival.state).toBe('arrived');
    expect(arrival.delayS).toBeGreaterThanOrEqual(2400);
    expect(arrival.lateS).toBe(2400);
    const closed = transitions.find((t) => t.toId === null)!;
    expect(closed.startS).toBeGreaterThan(22 * hourS);
    expect(closed.startS).toBeLessThan(23 * hourS);
  });

  test('a late departure goes in it; without the delay the runway closes on time', () => {
    const late = run([flight({ departureLateS: 0.75 * hourS })]);
    expect(late.board.departures[0]!.state).toBe('departed');
    expect(late.board.departures[0]!.delayS).toBeGreaterThanOrEqual(0.75 * hourS);
    expect(late.transitions.find((t) => t.toId === null)!.startS).toBeGreaterThan(22.25 * hourS);
    const onTime = run([flight({})]);
    expect(onTime.board.departures[0]!.state).toBe('departed');
    expect(onTime.board.departures[0]!.lateS).toBeUndefined();
    expect(onTime.transitions.find((t) => t.toId === null)!.startS).toBe(22 * hourS);
  });
});
