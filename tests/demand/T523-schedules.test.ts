import { describe, expect, it } from 'vitest';
import {
  airportSchedules,
  generateFlightSchedule,
  type FlightScheduleInput,
} from '../../src/demand/flight-schedule';
import {
  aircraftCode,
  aircraftTypes,
  codeAdmits,
  type AircraftCode,
} from '../../src/schema/aircraft';

// TASK-523: Lübeck-Blankensee (EDHL), a regional airport with a handful of small stands.
const codeOf = (typeId: string) => aircraftCode(aircraftTypes.find(({ id }) => id === typeId)!);

describe('TASK-523 flight schedules', () => {
  it('no compatible aircraft gives an empty schedule, not an error', () => {
    const input: FlightScheduleInput = {
      dailyMovements: 20,
      hourlyProfile: new Array(24).fill(1),
      typeMix: [{ typeId: 'A388', weight: 1 }],
      overnightShare: 0.1,
      maintenanceRate: 0,
      irregularTowRate: 0,
      runwayCount: 1,
      stands: [{ kind: 'remote', code: 'C', count: 4 }],
      // Helipads with no helicopter in the mix.
      helipadCount: 2,
      helicopterMovements: 6,
    };
    expect(generateFlightSchedule(input, 1)).toEqual([]);
  });

  it("a day's schedule at EDHL uses only aircraft that fit its stands, within its hours", () => {
    const profile = airportSchedules.EDHL!;
    expect(profile).toBeDefined();
    const stands: { kind: 'remote' | 'maintenance'; code: AircraftCode; count: number }[] = [
      { kind: 'remote', code: 'C', count: 5 },
      { kind: 'maintenance', code: 'B', count: 2 },
    ];
    const flights = generateFlightSchedule({ ...profile, runwayCount: 1, stands }, 523);
    expect(flights.length).toBeGreaterThan(5);
    for (const flight of flights) {
      const code = codeOf(flight.typeId);
      expect(code).not.toBeNull();
      expect(stands.some((s) => codeAdmits(s.code, code!))).toBe(true);
    }
    const movements = flights
      .flatMap(({ arrivalS, departureS }) => [arrivalS, departureS])
      .filter((t) => t >= 0 && t < 86400);
    expect(movements.every((t) => t >= 6 * 3600 && t < 22 * 3600)).toBe(true);
  });
});
