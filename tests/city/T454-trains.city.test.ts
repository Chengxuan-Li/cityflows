import { describe, expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compare, differs, startMover } from '../../bench/train-compare';
import { runRailCity } from '../../bench/train-mover';
import { compileRail } from '../../src/network/rail';
import { railTimetable } from '../../src/network/trams';
import { limit } from '../timeouts';

/** The bundled cities with rail, whether their timetable is one the stateful trains can keep, and,
 * of main before TASK-454, the timetable and a digest of the crossings and trains seen each second
 * for ten minutes from 07:00 without road traffic. (State hashes with traffic: `bench/train-mover.ts`
 * against main; a pin would move with every change to the traffic.) */
const cities = [
  ['boston-logan', true, 'ddf677be/b115a377', '92bd87b823330ca0'],
  ['freiburg', false, 'bf158e53/427b4cee', 'c5b435b9b7b25d4d'],
  ['heathrow', false, 'f4ec4b66/786bcc6d', 'c41dec9dd0575198'],
  ['london-city-airport', true, '70839f0a/f142339d', '57cffda1970c3efa'],
  ['luebeck', true, '88207a81/f37b9e42', '38103aebce247de2'],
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
