import { describe, expect, it } from 'vitest';
import type { CompiledCity } from '../../src/network';
import { createCellModel, DEFAULT_CELL_PARAMS, type CellTiers } from '../../src/sim/cells';

// Traffic cells, phase 2b: a cell's exit road lets its records out at the road's fitted capacity,
// shared by its ways on; a way without room holds its own records only.
function model(vph: number, exitBurstS = 0) {
  const compiled = {
    roads: [
      { to: 0, lanes: [0] },
      { to: 1, lanes: [1] },
      { to: 1, lanes: [2] },
    ],
    nodes: [{ control: 'signal' }, { control: 'none' }],
  } as unknown as CompiledCity;
  const tiers = {
    cellCount: 1,
    laneM: Float64Array.of(10_000),
    cellOfRoad: Int32Array.of(0, 0, 0),
  } as unknown as CellTiers;
  const params = { ...DEFAULT_CELL_PARAMS, exitBurstS };
  const cells = createCellModel(compiled, 8, tiers, params, {
    laneKm: DEFAULT_CELL_PARAMS.laneKm,
    cells: 1,
    roads: 3,
    generic: { g0: 1, a: 0, b: 1 },
    g: {},
    discharge: { generic: [500, 600], roads: [0], vph: [vph] },
  });
  cells.tick(0);
  return cells;
}

/** Runs the exits for `seconds` at 0.1 s steps; returns who left when. */
function run(cells: ReturnType<typeof model>, seconds: number, room: (id: number) => boolean) {
  const out: [number, number][] = [];
  for (let k = 1; k <= seconds * 10; k++)
    cells.stepExits(0.1, (id) => {
      if (!room(id)) return false;
      cells.leave(id);
      out.push([id, +(k / 10).toFixed(1)]);
      return true;
    });
  return out;
}

describe('cell exits', () => {
  it('a fitted road lets its records out at its capacity, the first at once', () => {
    const cells = model(360); // 10 s a car
    for (let id = 0; id < 3; id++) {
      cells.enter(id, 0, 1, 10, 0);
      cells.wait(id, 0, id === 1 ? 2 : 1);
    }
    expect(cells.exitS(0)).toBe(10);
    expect(run(cells, 25, () => true)).toEqual([
      [0, 0.1],
      [1, 10.1],
      [2, 20.1],
    ]);
  });

  it('a way without room holds its records, not those for another way', () => {
    const cells = model(3600);
    for (let id = 0; id < 4; id++) {
      cells.enter(id, 0, 1, 10, 0);
      cells.wait(id, 0, id < 2 ? 1 : 2);
    }
    // Road 1 has no room: records 0 and 1 wait, 2 and 3 (to road 2) go on, one a second.
    expect(run(cells, 3, (id) => id >= 2)).toEqual([
      [2, 0.1],
      [3, 1.1],
    ]);
    expect(cells.waiting[0]).toBe(1);
    expect(cells.waiting[1]).toBe(1);
  });

  it('an exit nobody waited at lets a burst straight on, then its capacity', () => {
    const cells = model(360, 25); // 10 s a car, 25 s banked
    for (let id = 0; id < 4; id++) {
      cells.enter(id, 0, 1, 10, 0);
      cells.wait(id, 0, 1);
    }
    expect(run(cells, 20, () => true)).toEqual([
      [0, 0.1],
      [1, 0.1],
      [2, 5.1],
      [3, 15.1],
    ]);
  });

  it('roads without a fit take the generic capacity a lane by their end control', () => {
    const cells = model(360);
    expect(cells.exitS(1)).toBe(6); // 600 veh/h a lane, one lane
  });
});
