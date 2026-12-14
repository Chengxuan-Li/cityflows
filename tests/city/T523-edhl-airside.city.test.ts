import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { readOsmTiles } from '../../bench/osm-tiles';
import { generateFlightSchedule, regionalAirportSchedule } from '../../src/demand/flight-schedule';
import { importOsm } from '../../src/importers/osm';
import { compile } from '../../src/network';
import { aircraftCode, aircraftTypes, codeAdmits } from '../../src/schema/aircraft';
import type { Scenario } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { expectAirsideTopology } from '../airside-topology';
import { overlaps, runwayConflictCheck } from '../sim/aircraft-checks';
import { limit } from '../timeouts';

// TASK-523: Lübeck-Blankensee (EDHL) as the full extract of Lübeck and surroundings maps it
// (fixtures/osm/luebeck-region/): one runway, aprons and taxiways, no mapped stand, two model
// flying strips. Imported here on its own, the airport and its surroundings.
const polygon: [number, number][] = [
  [10.68, 53.793],
  [10.74, 53.793],
  [10.74, 53.815],
  [10.68, 53.815],
];
let imported: ReturnType<typeof importOsm> | undefined;
const edhl = () => {
  imported ??= importOsm(readOsmTiles('fixtures/osm/luebeck-region'), {
    importerVersion: '1',
    polygon,
    terrain: false,
  });
  if (!imported.ok) throw new Error('EDHL must import');
  return imported;
};

test(
  'EDHL compiles an airside with its runway 07/25, taxiways and stands',
  () => {
    const { city, diagnostics } = edhl();
    const airport = city.airport!;
    expect([airport.name, airport.iata, airport.icao]).toEqual([
      'Flughafen Lübeck-Blankensee',
      'LBC',
      'EDHL',
    ]);
    // The model strips are left out; the displaced threshold stays part of 07/25.
    const runways = Object.values(airport.runways);
    expect(runways.map((r) => [r.ref, r.ends.map((e) => e.designator)])).toEqual([
      ['07/25', ['07', '25']],
    ]);
    expect(runways[0]!.lengthM).toBeGreaterThan(2050);
    expect(diagnostics.find((d) => d.code === 'osm_airport_light_strip')?.refs).toEqual([
      'way/82429125',
      'way/82429126',
    ]);
    // Stands inferred along the aprons' taxilanes, each with a lead-in and a code.
    const stands = Object.values(airport.stands);
    expect(stands.length).toBeGreaterThanOrEqual(5);
    for (const stand of stands) {
      expect(stand.provenance.inferred).toContain('stand');
      expect(stand.leadIn.length).toBeGreaterThan(0);
      expect(stand.maxCode).not.toBeNull();
    }
    expect(diagnostics.some((d) => d.code === 'airport_stands_inferred')).toBe(true);
    expect(Object.values(airport.holdingPositions).length).toBe(8);
    expectAirsideTopology(airport);
    const result = compile(city);
    expect(result.ok).toBe(true);
  },
  limit(180_000),
);

test(
  "a day's schedule at EDHL uses only aircraft that fit its stands, and the whole day flies clear",
  () => {
    const { city } = edhl();
    const result = compile(city);
    if (!result.ok || !result.compiled.airside) throw new Error('EDHL must compile an airside');
    const stands = Object.values(city.airport!.stands);
    const flights = generateFlightSchedule(
      {
        ...regionalAirportSchedule,
        runwayCount: 1,
        stands: stands.map((s) => ({ kind: s.kind, code: s.maxCode!, count: 1 })),
      },
      1,
    );
    expect(flights.length).toBeGreaterThan(10);
    for (const flight of flights) {
      const code = aircraftCode(aircraftTypes.find(({ id }) => id === flight.typeId)!)!;
      expect(stands.some((s) => codeAdmits(s.maxCode!, code))).toBe(true);
    }
    const scenario: Scenario = {
      id: 'edhl',
      name: 'EDHL',
      seed: 1,
      startS: 6 * 3600,
      endS: 23.5 * 3600,
      demand: {
        seed: 1,
        personsPerResident: 0,
        carShare: 1,
        workStart: { meanS: 8 * 3600, sdS: 1800 },
        workDuration: { meanS: 9 * 3600, sdS: 3600 },
        gravityScaleM: 5000,
        throughTripsPerHour: new Array(24).fill(0),
      },
      simParams: {},
    };
    const engine = createEngine();
    engine.load({ compiled: result.compiled, trips: [], scenario });
    const board = engine.flightBoard()!;
    expect(board.arrivals.length).toBeGreaterThan(5);
    // The airside gate the other airports pass: no two bodies overlap and no runway is shared
    // but by the pairs approved by design (TASK-345, TASK-360).
    const runwayConflicts = runwayConflictCheck(result.compiled.airside);
    let conflicts = 0;
    for (let step = 0; engine.timeS < scenario.endS; step++) {
      engine.step();
      if (step % 20) continue;
      const aircraft = engine.snapshot().aircraft ?? [];
      expect(overlaps(aircraft), `bodies at ${engine.timeS} s`).toEqual([]);
      conflicts += runwayConflicts(aircraft);
    }
    const metrics = engine.metrics().aircraft!;
    expect(conflicts).toBe(0);
    expect(metrics.stuck).toBe(0);
    // Every movement of the day flies by the curfew's first hour (06:00 to 22:00, 30 movements).
    // 2026-12-13: the GA apron's stand, laid out for code A, was given code C, so a PC24 parked
    // there overnight stood across the way in to Apron 1 and the B738 due 21:14 never landed.
    const day = engine.metrics().flights!;
    expect(day.scheduled).toBe(30);
    expect(day.completed).toBe(day.scheduled);
    expect(metrics.landed + metrics.departed).toBe(day.scheduled);
  },
  limit(300_000),
);

test(
  'the bundled region runs EDHL’s whole day through the engine without conflict or a stuck aircraft',
  async () => {
    const project = await openBundled('luebeck-region');
    const result = compile(project.city);
    if (!result.ok || !result.compiled.airside)
      throw new Error('The region must compile an airside');
    const scenario = project.scenarios[0]!;
    // Airside only (no road trips), from before the first movement to past the curfew.
    const engine = createEngine();
    engine.load({
      compiled: result.compiled,
      trips: [],
      scenario: { ...scenario, startS: 5 * 3600, endS: 23 * 3600 },
    });
    const board = engine.flightBoard()!;
    const scheduled = board.arrivals.length + board.departures.length;
    expect(scheduled).toBeGreaterThan(20);
    const runwayConflicts = runwayConflictCheck(result.compiled.airside);
    let conflicts = 0;
    for (let step = 0; engine.timeS < 23 * 3600; step++) {
      engine.step();
      if (step % 20) continue;
      const aircraft = engine.snapshot().aircraft ?? [];
      expect(overlaps(aircraft), `bodies at ${engine.timeS} s`).toEqual([]);
      conflicts += runwayConflicts(aircraft);
    }
    const metrics = engine.metrics().aircraft!;
    expect(conflicts).toBe(0);
    expect(metrics.stuck).toBe(0);
    // Every movement of the day flies by 23:00 (2026-12-13: with the GA stand capped at code A, the
    // PC24 parked there no longer stands across the way in to Apron 1, so the B738 due 21:14 lands).
    const day = engine.metrics().flights!;
    expect(day.scheduled).toBe(30);
    expect(scheduled).toBe(day.scheduled);
    expect(day.completed).toBe(day.scheduled);
    expect(metrics.landed + metrics.departed).toBe(day.scheduled);
  },
  limit(1_200_000),
);
