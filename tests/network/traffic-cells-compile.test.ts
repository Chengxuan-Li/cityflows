import { describe, expect, it } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { town } from '../../src/fixtures/town';
import type { City } from '../../src/schema';
import {
  buildCellArchive,
  compileByCellsInTurns,
  decodeJson,
  encodeJson,
  readCellIndex,
} from '../../src/network/cell-archive';
import { firstDifference } from '../../src/network/cell-compile';
import { compile } from '../../src/network/compile';
import { nodeExtras } from '../../src/network/junctions';

// Traffic cells, phase 4 (docs/decisions/2026-12-17-traffic-cells.md): the city compiled a cell
// at a time, each with its halo, by the cell plan read back, in any order, is the whole compile.
// tests/city/traffic-cells-compile.city.test.ts checks the same on the real places.

/** Each city with the cell size that cuts it into a few cells. */
const cities: [string, () => City, number][] = [
  ['grid5x5', grid5x5, 0.5],
  ['town', town, 3],
];

describe('traffic cells (phase 4 compile by cell)', () => {
  it.each(cities)(
    '%s: the cells by the plan read back are the whole compile',
    async (_, make, laneKm) => {
      const city = make();
      const whole = compile(city, () => {});
      if (!whole.ok) throw new Error(JSON.stringify(whole.diagnostics.slice(0, 3)));
      const archive = buildCellArchive(city, whole.compiled, 'hash', {}, laneKm);
      expect(archive.plan.count).toBeGreaterThan(1);
      const index = readCellIndex(archive.index);
      expect(index.city).toBe('hash');
      const order = Array.from({ length: index.plan.count }, (_, cell) => cell).reverse();
      let turns = 0;
      const joined = await compileByCellsInTurns(
        city,
        index,
        order,
        async () => turns++,
        () => {},
      );
      expect(turns).toBe(index.plan.count);
      if (!joined.ok) throw new Error('The cells do not compile');
      expect(firstDifference(joined.compiled, whole.compiled)).toBeNull();
      expect(
        firstDifference(
          joined.compiled.nodes.map(nodeExtras),
          whole.compiled.nodes.map(nodeExtras),
        ),
      ).toBeNull();
      const key = (d: unknown) => JSON.stringify(d);
      expect(joined.diagnostics.map(key).sort()).toEqual(whole.diagnostics.map(key).sort());
    },
  );

  it('keeps the numbers JSON cannot hold, typed arrays and maps', () => {
    const value = {
      n: [-0, Infinity, -Infinity, NaN, 1.5],
      f: Float64Array.of(0, -0, Infinity, 2.25),
      i: Int32Array.of(-1, 7),
      m: new Map([['a', 1]]),
      u: undefined,
    };
    const back = decodeJson<typeof value>(encodeJson(value));
    expect(firstDifference(back, value)).toBeNull();
    expect(Object.is(back.n[0], -0)).toBe(true);
    expect(back.f).toBeInstanceOf(Float64Array);
    expect('u' in back).toBe(false);
  });
});
