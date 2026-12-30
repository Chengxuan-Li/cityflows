import { describe, expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compare, differs, startMover } from '../../bench/train-compare';
import { runRailCity } from '../../bench/train-mover';
import { compileRail } from '../../src/network/rail';
import { railTimetable } from '../../src/network/trams';
import { compile } from '../../src/network';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { crossingWarningS } from '../../src/sim/trains/crossings';
import { createStatefulMover } from '../../src/sim/trains/stateful';
import { createVehicleProfiles } from '../../src/sim/vehicle';
import { limit } from '../timeouts';

/** The bundled cities with rail, whether their timetable is one the stateful trains can keep, and,
 * of main before TASK-454, the timetable and a digest of the crossings and trains seen each second
 * for ten minutes from 07:00 without road traffic. (State hashes with traffic: `bench/train-mover.ts`
 * against main; a pin would move with every change to the traffic.) Freiburg's rail lines (phase 5)
 * re-pin its table and digest: route 1 runs over the second track of the Hauptbahnhof. */
const cities = [
  ['boston-logan', true, 'ddf677be/b115a377', '92bd87b823330ca0'],
  ['freiburg', false, '7c8aa200/427b4cee', '8387c1d9b82d8e7e'],
  ['heathrow', false, 'f4ec4b66/786bcc6d', 'c41dec9dd0575198'],
  // Car exits found with the city's own gateways: London City's import allocates four ids more, so its rail ids and the generated trains' offsets move.
  ['london-city-airport', true, 'f53679e6/f1b07dee', '95d5b29f7186d91e'],
  // TASK-449: Lübeck's import allocates one id more, so its rail ids and the generated trains'
  // offsets move.
  ['luebeck', true, 'f45221d6/6e6d25f8', '42a9bcf5731763fd'],
  ['munich', false, '0d505d0f/6f7324ad', '3c1ef972182ac56b'],
  ['philadelphia', true, 'f49a8097/390ffd98', 'fd584f0e9c43fbd5'],
  ['sindelfingen', true, 'b28ccd7f/7c92a9e3', '0db9c8de2cbc9d98'],
  ['york', true, 'd91f0be2/92de3c5e', 'b919cbe2d6471de7'],
  ['zurich-airport', true, 'eea34277/a37aa5d3', 'aceb64efcac4f172'],
] as const;

describe.each(cities)('T454 %s', (id, equal, table, seen) => {
  test('off: hashes as before', { timeout: limit(180_000) }, async () => {
    const run = await runRailCity(id, { minutes: 10, scale: 0 });
    expect(run.table.hash).toBe(table);
    expect(run.seen).toBe(seen);
  });

  test(
    `on: no overlap, no shared block, two hours${equal ? ', the timetable train by train' : ''}`,
    { timeout: limit(180_000) },
    async () => {
      const { city } = await openBundled(id);
      const rail = compileRail(city)!;
      const watch = startMover(rail, railTimetable(rail));
      const compared = compare(watch);
      expect(compared.length).toBeGreaterThan(10);
      expect(watch.overlaps + watch.shared).toBe(0);
      if (!equal) return;
      expect(compared.filter(differs)).toEqual([]);
      const worstM = Math.max(...compared.map((c) => c.positionM));
      // Lübeck's trains brake 2.6 m earlier at one place; TASK-423.
      expect(worstM).toBeLessThan(id === 'luebeck' ? 2.7 : 0.01);
    },
  );
});

test.each(['freiburg', 'munich', 'sindelfingen', 'zurich-airport'])(
  'T454 %s: on: every train finds its crossings closed and warned in full, and they open',
  { timeout: limit(180_000) },
  async (id) => {
    const { city } = await openBundled(id);
    const compiled = compile({ ...city, airport: undefined });
    if (!compiled.ok) throw new Error('compile');
    const rail = compiled.compiled.rail!;
    const profiles = createVehicleProfiles(DEFAULT_SIM_PARAMS);
    const warningsS = rail.facilities!.map((f) => crossingWarningS(compiled.compiled, f, profiles));
    const startS = 7 * 3600;
    const mover = createStatefulMover(rail, railTimetable(rail), warningsS, 0.1, startS);
    const { trains } = mover;
    const on = new Set<string>(),
      openS = new Float64Array(warningsS.length),
      none = new Uint8Array(warningsS.length);
    let passes = 0;
    for (let i = 0; i < 18_000; i++) {
      mover.step(startS + i / 10, none);
      for (const run of trains.active()) {
        if (run.state !== 'running') continue;
        const { halfM } = trains.layout.lines[run.route]!.motion;
        trains.passes()[run.route]!.forEach((pass, k) => {
          const key = `${run.id}/${k}`;
          if (run.body.atM + halfM < pass.fromM || run.body.atM - halfM > pass.toM) return;
          const heldS = trains.timeS - trains.protectedS(pass.facility);
          expect(heldS).toBeGreaterThan(3);
          if (on.has(key)) return;
          on.add(key);
          // Under way at 07:00, it may have entered before.
          if (i < 600) return;
          passes++;
          expect(heldS).toBeGreaterThan(warningsS[pass.facility]! - 0.15);
        });
      }
      for (let f = 0; f < openS.length; f++)
        if (Number.isNaN(trains.protectedS(f))) openS[f] = openS[f]! + 0.1;
    }
    expect(passes).toBeGreaterThan(10);
    openS.forEach((s) => expect(s).toBeGreaterThan(0.25 * 1800));
  },
);
