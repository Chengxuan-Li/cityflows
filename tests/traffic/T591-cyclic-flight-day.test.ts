import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compile } from '../../src/network';
import { createAircraftFleet } from '../../src/sim/aircraft';
import { createFlightOperations } from '../../src/sim/flight-operations';
import { createGroundVehicles } from '../../src/sim/ground-vehicles';
import { limit } from '../timeouts';

// TASK-591 (docs/decisions/2026-12-27-fra-night-seam.md): a cyclic day (bench/fra-flight-day.ts
// --cyclic) on London City, whose curfew (22:00 to 06:00) holds 03:00: run from 00:00 to 27:00,
// the apron at 27:00 is the apron at 03:00, so the day replays with no seam there. Each overnight
// carry-out lands with its pair's carry-in's registration and spends the night on the stand that
// carry-in stood on at the start; no ground vehicle is out at either time.

async function cyclicDay(seed: number) {
  const project = await openBundled('london-city-airport');
  const result = compile(project.city);
  if (!result.ok || !result.compiled.airside) throw new Error('London City must compile');
  const fleet = createAircraftFleet(result.compiled.airside, seed, { yieldUnstarted: true });
  const operations = createFlightOperations(fleet, seed, 0, undefined, { cyclic: {} });
  const ground = createGroundVehicles(
    result.compiled,
    {
      snapshot: () => fleet.snapshot(),
      movementSpace: () => fleet.movementSpace(),
      drainTurnarounds: () => operations.drainTurnarounds(),
    },
    { startTugs: false, stuckLeaveS: 600 },
  );
  const apron = () => ({
    aircraft: fleet.snapshot().map((p) => {
      const v = p.visual ?? p;
      return { reg: p.registration, type: p.typeId, state: p.state, x: v.x, y: v.y, h: v.heading };
    }),
    vehicles: ground.snapshot().length,
  });
  let atThree: ReturnType<typeof apron> | null = null;
  for (let step = 0; step <= 27 * 36_000; step++) {
    const timeS = step / 10;
    operations.step(timeS);
    fleet.step(timeS);
    ground.step(timeS);
    if (step === 3 * 36_000) atThree = apron();
  }
  return { atThree: atThree!, atEnd: apron(), metrics: operations.metrics() };
}

test.for([1, 2])(
  'London City cyclic day with seed %i: the apron at 27:00 is the apron at 03:00',
  { timeout: limit(180_000) },
  async (seed) => {
    const { atThree, atEnd, metrics } = await cyclicDay(seed);
    expect(metrics.completed).toBe(metrics.scheduled);
    expect(atThree.aircraft.length).toBeGreaterThan(0);
    expect(atEnd.aircraft.length).toBe(atThree.aircraft.length);
    const end = new Map(atEnd.aircraft.map((p) => [p.reg, p]));
    for (const p of atThree.aircraft) {
      const q = end.get(p.reg);
      expect(q, p.reg).toBeDefined();
      expect(q!.type).toBe(p.type);
      expect(q!.state).toBe(p.state);
      expect(Math.hypot(q!.x - p.x, q!.y - p.y)).toBeLessThan(0.01);
      expect(Math.abs(Math.atan2(Math.sin(q!.h - p.h), Math.cos(q!.h - p.h)))).toBeLessThan(0.001);
    }
    expect(atThree.vehicles).toBe(0);
    expect(atEnd.vehicles).toBe(0);
  },
);
