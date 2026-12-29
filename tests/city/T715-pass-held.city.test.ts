import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compile } from '../../src/network';
import { createAircraftFleet } from '../../src/sim/aircraft';
import { createFlightOperations } from '../../src/sim/flight-operations';
import { createGroundVehicles } from '../../src/sim/ground-vehicles';
import { groundOverlaps } from '../sim/ground-vehicle-checks';
import { limit } from '../timeouts';

// TASK-715 (docs/decisions/2026-12-28-fra-ground.md): ground vehicles that pass aircraft held
// where they stand (`passHeld`: a push the start order refuses, an aircraft standing still in a
// queue) still never come onto an aircraft or another vehicle, run the same twice, and leave the
// aircraft as they are. London City's morning bank, as ground-vehicles.city.test.ts.

const word = (hash: number, value: number) => {
  for (let i = 0; i < 4; i++) {
    hash = Math.imul(hash ^ (value & 0xff), 0x01000193);
    value >>>= 8;
  }
  return hash;
};

async function morning(passHeld: boolean | null) {
  const project = await openBundled('london-city-airport');
  const result = compile(project.city);
  if (!result.ok || !result.compiled.airside) throw new Error('London City must compile');
  const fleet = createAircraftFleet(result.compiled.airside, 1);
  const operations = createFlightOperations(fleet, 1, 0);
  const ground =
    passHeld === null
      ? null
      : createGroundVehicles(
          result.compiled,
          {
            snapshot: () => fleet.snapshot(),
            movementSpace: () => fleet.movementSpace(),
            drainTurnarounds: () => operations.drainTurnarounds(),
          },
          { passHeld },
        );
  let withAircraft = 0,
    between = 0;
  for (let step = 0; step <= 9 * 36_000; step++) {
    const timeS = step / 10;
    operations.step(timeS);
    fleet.step(timeS);
    ground?.step(timeS);
    if (!ground || step % 10 !== 0 || timeS < 6 * 3600) continue;
    const found = groundOverlaps(ground.snapshot(), fleet.snapshot());
    withAircraft += found.withAircraft.length;
    between += found.withVehicles.length;
  }
  return {
    fleetHash: fleet.hash(word, 0x811c9dc5) >>> 0,
    groundHash: ground ? ground.hash(word, 0x811c9dc5) >>> 0 : 0,
    metrics: ground?.metrics(),
    withAircraft,
    withVehicles: between,
  };
}

test(
  'London City: vehicles that pass held aircraft keep clear of aircraft and of each other',
  { timeout: limit(300_000) },
  async () => {
    const run = await morning(true);
    const before = await morning(false);
    const m = run.metrics!;
    const b = before.metrics!;
    console.info({
      served: [b.served, m.served],
      dropped: [b.dropped, m.dropped],
      withdrawn: [b.withdrawn, m.withdrawn],
      stuck: [b.stuck, m.stuck],
    });
    expect(run.withAircraft).toBe(0);
    expect(run.withVehicles).toBe(0);
    expect(m.served).toBeGreaterThanOrEqual(b.served - 2);
    expect((await morning(true)).groundHash).toBe(run.groundHash);
    expect((await morning(null)).fleetHash).toBe(run.fleetHash);
  },
);
