import { expect, test } from 'vitest';
import { transitTown } from '../fixtures/transit-plan';
import { compile } from '../network';
import type { City } from '../schema';
import { busTimes, planOperations, type Run } from './blocks';
import type { RunTimes } from './mover';

function operations(city: City) {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const transit = result.compiled.transit!;
  const bus = busTimes(transit);
  // The tram's own mover is not here: 60 s a leg, at once ready to go back.
  const times: RunTimes = {
    legsS: (p) => bus.legsS(p) ?? transit.patterns[p]!.stops.slice(1).map(() => 60),
    turnS: (p) => bus.turnS(p),
  };
  return { transit, bus, times, ...planOperations(transit, times) };
}

/** The records of a plan inserted in the opposite order. */
function reversed(city: City): City {
  const flip = <T>(record: Record<string, T>) =>
    Object.fromEntries(Object.entries(record).reverse()) as Record<string, T>;
  const { stops, lines, vehicleTypes, depots, source } = city.transit!;
  return {
    ...city,
    transit: {
      stops: flip(stops),
      lines: flip(lines),
      vehicleTypes: flip(vehicleTypes),
      depots: flip(depots),
      source,
    },
  };
}

test('same plan, same blocks', () => {
  const { city } = transitTown();
  const a = operations(city);
  expect(a.runs.length).toBeGreaterThan(300);
  expect(a.runs.map(({ idx }) => idx)).toEqual(a.runs.map((_, i) => i));
  expect(new Set(a.runs.map(({ id }) => id)).size).toBe(a.runs.length);
  for (const other of [transitTown().city, reversed(city)]) {
    const { runs, blocks } = operations(other);
    expect({ runs, blocks }).toEqual({ runs: a.runs, blocks: a.blocks });
  }

  // Another line's new headway changes no run or block of this one.
  const edited = structuredClone(city);
  const { service } = Object.values(edited.transit!.lines).find(({ name }) => name === '1')!
    .patterns[0]!;
  if (service.kind === 'headway') service.windows[0]!.headwayS = 450;
  const b = operations(edited);
  const of = ({ transit, runs, blocks }: typeof a, name: string) => {
    const line = transit.lines.find((l) => l.name === name)!.idx;
    return blocks
      .filter((block) => block.line === line)
      .map(({ id, runs: own, turns }) => ({ id, turns, runs: own.map((run) => runs[run]!.id) }));
  };
  for (const name of ['2', 'T']) expect(of(b, name)).toEqual(of(a, name));
  expect(of(b, '1')).not.toEqual(of(a, '1'));
});

test("a block's trips and layovers sum", () => {
  const { transit, times, runs, blocks } = operations(transitTown().city);
  // Every run is one vehicle's.
  expect(blocks.flatMap((block) => block.runs).sort((a, b) => a - b)).toEqual(
    runs.map(({ idx }) => idx),
  );
  for (const block of blocks) {
    const own = block.runs.map((run) => runs[run]!);
    const trips = own.reduce((sum, run) => sum + run.endS - run.departS, 0);
    const between = block.turns.reduce((sum, { turnS, layoverS }) => sum + turnS + layoverS, 0);
    expect(trips + between).toBeCloseTo(block.endS - block.startS, 6);
    expect(block.turns).toHaveLength(own.length - 1);
    own.slice(1).forEach((run, i) => {
      const before = own[i]!;
      const pattern = transit.patterns[before.pattern]!;
      const { turnS, layoverS } = block.turns[i]!;
      expect(turnS).toBeCloseTo(times.turnS(before.pattern), 6);
      expect(layoverS).toBeGreaterThanOrEqual(pattern.layoverS ?? 180);
      expect(before.endS + turnS + layoverS).toBeCloseTo(run.departS, 6);
      // It goes on where the turn takes it: with the line's next pattern.
      const order = transit.lines[block.line]!.patterns;
      expect(run.pattern).toBe(order[(order.indexOf(before.pattern) + 1) % order.length]);
    });
  }
});

test('a run is its legs and least dwells, and may leave past midnight', () => {
  const { transit, bus, runs } = operations(transitTown().city);
  const ring = transit.lines.find(({ name }) => name === '2')!;
  const own = runs.filter(({ line }) => line === ring.idx);
  expect(own.map(({ departS }) => departS / 3600)).toEqual([7, 7.25, 7.5, 24.5]);
  const legsS = bus.legsS(ring.patterns[0]!)!;
  const last = own.at(-1) as Run;
  expect(last.endS - last.departS).toBeCloseTo(legsS.reduce((a, b) => a + b) + 3 * 15, 6);
  const cross = transit.lines.find(({ name }) => name === '1')!;
  const times = runs.filter(({ pattern }) => pattern === cross.patterns[0]);
  // Every ten minutes from 6:00 to before 25:30.
  expect(times).toHaveLength(117);
  expect(times.at(-1)!.departS).toBe(25.5 * 3600 - 600);
});

test('vehicles are as few as the round trip over the headway asks for', () => {
  const { transit, runs, blocks, times } = operations(transitTown().city);
  const cross = transit.lines.find(({ name }) => name === '1')!;
  const roundS = cross.patterns.reduce((sum, p) => {
    const run = runs.find(({ pattern }) => pattern === p)!;
    return sum + run.endS - run.departS + times.turnS(p) + transit.patterns[p]!.layoverS!;
  }, 0);
  const own = blocks.filter(({ line }) => line === cross.idx);
  // Both directions leave at the same minutes, so a vehicle waits for the next ten twice a round.
  expect(own.length).toBeGreaterThanOrEqual(Math.ceil(roundS / 600));
  expect(own.length).toBeLessThanOrEqual(Math.ceil(roundS / 600) + 1);
});

test('a pattern no mover times has no runs, and is counted', () => {
  const { transit, bus } = operations(transitTown().city);
  const tram = transit.lines.find(({ mode }) => mode === 'tram')!;
  const { runs, untimed } = planOperations(transit, bus);
  expect(untimed).toEqual(tram.patterns);
  expect(runs.some(({ line }) => line === tram.idx)).toBe(false);
});

test('without a turn a vehicle makes one trip', () => {
  const { city, lines } = transitTown();
  delete city.transit.lines[lines.ring]!.patterns[0]!.turn;
  const { transit, blocks } = operations(city);
  const ring = transit.index.line.get(lines.ring);
  expect(blocks.filter(({ line }) => line === ring).map(({ runs }) => runs.length)).toEqual([
    1, 1, 1, 1,
  ]);
});
