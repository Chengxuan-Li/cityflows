import { describe, expect, it } from 'vitest';
import type { CompiledCity } from '../../src/network';
import { createCellModel, DEFAULT_CELL_PARAMS, type CellTiers } from '../../src/sim/cells';

// Traffic cells, Track 1 (note 12.7): spillback. Three cells in a loop: cell i's road i leads into
// cell i + 1, its road 3 + i out of the loop (to road 6, the corridor). Each cell holds 450
// records, the count at which its supply is nothing (xj 0.15 of 3,000), every one due and waiting
// at its exit for the next cell, with one or two cells of the loop left before its way out.
function loop(floor: number) {
  const compiled = {
    roads: [0, 1, 2, 3, 4, 5, 6].map((r) => ({ to: r, lanes: [r] })),
    nodes: [0, 1, 2, 3, 4, 5, 6].map(() => ({ control: 'none' })),
  } as unknown as CompiledCity;
  const tiers = {
    cellCount: 3,
    laneM: Float64Array.of(22_500, 22_500, 22_500),
    cellOfRoad: Int32Array.of(0, 1, 2, 0, 1, 2, -1),
  } as unknown as CellTiers;
  const full = 450;
  const cells = createCellModel(
    compiled,
    3 * full,
    tiers,
    { ...DEFAULT_CELL_PARAMS, spillback: true, spillbackFloor: floor },
    {
      laneKm: DEFAULT_CELL_PARAMS.laneKm,
      cells: 3,
      roads: 7,
      generic: { g0: 1, a: 0, b: 1 },
      g: {},
      discharge: { generic: [1800, 1800], roads: [], vph: [] },
      supply: { peak: [150, 150, 150], xj: [0.15, 0.15, 0.15] },
    },
  );
  const left = new Int32Array(3 * full);
  const at = new Int32Array(3 * full);
  cells.tick(0);
  for (let id = 0; id < 3 * full; id++) {
    at[id] = Math.floor(id / full);
    left[id] = 1 + (id % 2);
    cells.enter(id, at[id]!, 1, 0.1, 0);
  }
  cells.tick(0); // the supply of full cells
  let out = 0;
  const due: number[] = [];
  const counts: number[][] = [];
  for (let t = 1; t <= 3 * 3600; t++) {
    if (t % DEFAULT_CELL_PARAMS.clockS === 0) cells.tick(t);
    for (const id of cells.due(t, due))
      if (left[id]! > 0) cells.wait(id, at[id]!, (at[id]! + 1) % 3);
      else cells.wait(id, 3 + at[id]!, 6);
    cells.stepExits(1, (id) => {
      const from = at[id]!;
      if (left[id] === 0) {
        cells.leave(id);
        out++;
        return true;
      }
      const to = (from + 1) % 3;
      if (!cells.accepts(to, from)) return false;
      cells.leave(id);
      cells.take(to, from);
      at[id] = to;
      left[id]!--;
      cells.enter(id, to, 1, 100, t);
      return true;
    });
    if (t % 1800 === 0) counts.push(Array.from(cells.count));
  }
  return { out, counts };
}

describe('cells spillback', () => {
  it('a loop of full cells without a floor stands for good', () => {
    const { out, counts } = loop(0);
    expect(out).toBe(0);
    for (const count of counts) expect(count).toEqual([450, 450, 450]);
  });

  it('the floor lets each take a car now and then, and the loop empties', () => {
    const { out, counts } = loop(DEFAULT_CELL_PARAMS.spillbackFloor);
    expect(out).toBe(1350);
    expect(counts.at(-1)).toEqual([0, 0, 0]);
    // It moves from the first half hour on.
    expect(counts[0]!.reduce((a, b) => a + b, 0)).toBeLessThan(1350);
  });
});
