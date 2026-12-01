import { expect, test } from 'vitest';
import { transitTown } from '../fixtures/transit-plan';
import { createRandom } from '../geo/random';
import { compile, type CTransit } from '../network';
import { busTimes, planOperations, type Operations } from './blocks';
import { createLedger } from './ledger';
import type { Mover, MoverCommand, MoverState, RunTimes } from './mover';

function town() {
  const result = compile(transitTown().city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.compiled.transit!;
}

/** Vehicles that are somewhere between stops until their leg's time, stretched by chance, is over. */
function fakeMover(
  transit: CTransit,
  times: RunTimes,
  blocks: number,
  legS: (block: number, stop: number) => number,
) {
  const vehicles = Array.from({ length: blocks }, () => ({
    out: false,
    stop: -1,
    reachS: Infinity,
    sinceS: null as number | null,
  }));
  let nowS = 0;
  const mover: Mover = {
    times,
    state(block): MoverState | null {
      const vehicle = vehicles[block]!;
      if (!vehicle.out) return null;
      if (vehicle.sinceS === null && nowS >= vehicle.reachS) vehicle.sinceS = nowS;
      const at = vehicle.sinceS === null ? null : { stop: vehicle.stop, sinceS: vehicle.sinceS };
      const { pos } = transit.stops[Math.max(0, vehicle.stop)]!;
      return { x: pos?.x ?? 0, y: pos?.y ?? 0, heading: 0, speedMps: at ? 0 : 10, at };
    },
    canEnter: () => true,
    command(block, command: MoverCommand, timeS) {
      const vehicle = vehicles[block]!;
      if (command.kind === 'leaveDepot') vehicle.out = true;
      else if (command.kind === 'finish') vehicle.out = false;
      else if (command.kind === 'drive') {
        vehicle.stop = command.stop;
        vehicle.sinceS = null;
        vehicle.reachS = timeS + legS(block, command.stop);
      }
    },
  };
  return { mover, tick: (timeS: number) => (nowS = timeS) };
}

/** A day of the plan on the fake mover, by the operations' part of the boundary only. */
function day(transit: CTransit, seed: number, lose?: { run: string; call: number }) {
  const bus = busTimes(transit);
  const times: RunTimes = {
    legsS: (p) => bus.legsS(p) ?? transit.patterns[p]!.stops.slice(1).map(() => 60),
    turnS: bus.turnS,
  };
  const { runs, blocks }: Operations = planOperations(transit, times);
  const ledger = createLedger(runs);
  const chance = createRandom(seed);
  const at = blocks.map(() => ({ run: 0, call: 0, untilS: null as number | null, out: false }));
  const idOf = (block: number) => runs[blocks[block]!.runs[at[block]!.run]!]!;
  const { mover, tick } = fakeMover(transit, times, blocks.length, (block, stop) => {
    const run = idOf(block);
    const planned = at[block]!.call ? (times.legsS(run.pattern)![at[block]!.call - 1] ?? 0) : 0;
    return planned * chance.derive(`${run.id}/${stop}/${at[block]!.call}`).uniform(1, 1.3);
  });
  const { places } = transit.vehicleTypes[0]!;
  const load = runs.map(() => 0);
  for (let timeS = 5 * 3600; timeS < 28 * 3600; timeS += 5) {
    tick(timeS);
    for (const block of blocks) {
      const own = at[block.idx]!;
      if (own.run >= block.runs.length) continue;
      const run = idOf(block.idx);
      const onward = () => {
        own.untilS = null;
        if (++own.call < run.calls.length)
          mover.command(block.idx, { kind: 'drive', stop: run.calls[own.call]!.stop }, timeS);
        else nextRun();
      };
      const nextRun = () => {
        Object.assign(own, { run: own.run + 1, call: 0, untilS: null });
        if (own.run >= block.runs.length) mover.command(block.idx, { kind: 'finish' }, timeS);
        else
          mover.command(block.idx, { kind: 'drive', stop: idOf(block.idx).calls[0]!.stop }, timeS);
      };
      if (!own.out) {
        if (timeS < block.startS - 60) continue;
        own.out = true;
        mover.command(block.idx, { kind: 'leaveDepot' }, timeS);
        mover.command(block.idx, { kind: 'drive', stop: run.calls[0]!.stop }, timeS);
      }
      const { at: stand } = mover.state(block.idx)!;
      if (!stand) continue;
      const call = run.calls[own.call]!;
      expect(stand.stop).toBe(call.stop);
      const random = chance.derive(`${run.id}#${own.call}`);
      const last = own.call === run.calls.length - 1;
      if (own.untilS === null) {
        const off = last ? load[run.idx]! : Math.floor(random.uniform(0, load[run.idx]! + 1));
        load[run.idx]! -= off;
        ledger.arrive(run.idx, timeS, off);
        if (lose && run.id === lose.run && own.call === lose.call) {
          ledger.cancel(run.idx, 'broken down');
          mover.command(block.idx, { kind: 'cancel', reason: 'broken down' }, timeS);
          nextRun();
          continue;
        }
        own.untilS = Math.max(call.departS, timeS + (call.departS - call.arriveS));
        mover.command(block.idx, { kind: 'dwell', untilS: own.untilS }, timeS);
      }
      if (timeS < own.untilS) continue;
      const wish = last ? 0 : Math.floor(random.uniform(0, 90));
      const on = Math.min(wish, places - load[run.idx]!);
      load[run.idx]! += on;
      ledger.depart(run.idx, timeS, on, wish - on);
      onward();
    }
  }
  return { runs, ledger };
}

test('a run ledger sums', () => {
  const transit = town();
  const { runs, ledger } = day(transit, 7);
  const records = ledger.records();
  const totals = ledger.totals();
  expect(totals.runs).toBe(runs.length);
  expect(totals.done).toBe(runs.length);
  expect(totals.served).toBe(totals.calls);
  expect(totals.denied).toBeGreaterThan(0);
  expect(totals.boarded).toBeGreaterThan(1000);
  expect(totals.boarded).toBe(totals.alighted + totals.aboard);
  expect(totals.aboard).toBe(0);
  expect(totals.delayS).toBeCloseTo(
    records.reduce(
      (sum, r) => sum + r.calls.at(-1)!.departedS! - r.calls.at(-1)!.plannedDepartS,
      0,
    ),
  );
  expect(totals.delayS).toBeGreaterThan(0);
  for (const { calls, aboard } of records) {
    let load = 0;
    for (const call of calls) {
      load += call.boarded - call.alighted;
      expect(call.load).toBe(load);
      expect(load).toBeLessThanOrEqual(transit.vehicleTypes[0]!.places);
      expect(call.departedS).toBeGreaterThanOrEqual(call.arrivedS!);
      expect(call.departedS).toBeGreaterThanOrEqual(call.plannedDepartS);
    }
    expect(aboard).toBe(load);
  }
  // Seeded by run, so the same day again, and another with another seed.
  expect(day(transit, 7).ledger.records()).toEqual(records);
  expect(day(transit, 8).ledger.records()).not.toEqual(records);
});

test('a run lost on the way keeps its reason, and the sums still close', () => {
  const transit = town();
  const { runs } = day(transit, 7);
  const ring = transit.lines.find(({ name }) => name === '2')!;
  const { id } = runs.find(({ line }) => line === ring.idx)!;
  const { ledger } = day(transit, 7, { run: id, call: 2 });
  const totals = ledger.totals();
  expect(totals.cancelled).toBe(1);
  expect(totals.done).toBe(runs.length - 1);
  expect(totals.calls).toBe(totals.served + totals.skipped + totals.open);
  expect(totals.open).toBe(2);
  expect(totals.boarded).toBe(totals.alighted + totals.aboard);
  const lost = ledger.records().find(({ run }) => run === id)!;
  expect([lost.state, lost.reason, lost.aboard]).toEqual([
    'cancelled',
    'broken down',
    totals.aboard,
  ]);
});

test('skips, cancellations and wrong entries', () => {
  const { runs } = planOperations(town(), busTimes(town()));
  const ledger = createLedger(runs);
  expect(ledger.totals()).toMatchObject({ waiting: runs.length, done: 0, open: sumCalls() });
  function sumCalls() {
    return runs.reduce((sum, run) => sum + run.calls.length, 0);
  }
  ledger.cancel(0, 'no vehicle');
  expect(() => ledger.arrive(0, 0)).toThrow(/cancelled/);
  expect(() => ledger.depart(1, 0)).toThrow(/not reached/);
  ledger.arrive(1, 100);
  expect(() => ledger.skip(1, 'closed')).toThrow(/stands/);
  expect(() => ledger.depart(1, 99)).toThrow(/not reached/);
  ledger.depart(1, 120, 5);
  expect(() => ledger.arrive(1, 200, 6)).toThrow(/More alight/);
  ledger.skip(1, 'closed');
  expect(ledger.totals()).toMatchObject({ cancelled: 1, running: 1, skipped: 1, served: 1 });
  expect(ledger.records()[1]).toMatchObject({ aboard: 5, state: 'running' });
});
