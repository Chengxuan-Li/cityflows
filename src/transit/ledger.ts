import type { Run } from './blocks';

// TASK-450: what became of every planned run, planned against actual. Pure bookkeeping in run order;
// every run is open, done, or cancelled with a reason, and every rider who boarded has alighted or
// is aboard.

export interface CallRecord {
  stop: number;
  plannedArriveS: number;
  plannedDepartS: number;
  arrivedS: number | null;
  departedS: number | null;
  skipped: string | null; // why the stop was not served
  alighted: number;
  boarded: number;
  denied: number; // left behind for want of room
  load: number; // aboard when it left, or at the last stop after all got off
}
export interface RunRecord {
  run: string;
  line: number;
  state: 'waiting' | 'running' | 'done' | 'cancelled';
  reason: string | null; // of a cancelled run
  calls: CallRecord[];
  /** Of the last call it made: after the plan, negative before it. Null before the first call. */
  delayS: number | null;
  aboard: number;
}
export interface LedgerTotals {
  runs: number;
  waiting: number;
  running: number;
  done: number;
  cancelled: number;
  calls: number; // planned
  served: number;
  skipped: number;
  open: number; // neither served nor skipped: to come, or lost with a cancelled run
  boarded: number;
  alighted: number;
  aboard: number;
  denied: number;
  delayS: number; // summed over the done runs, at their last stop
}

const sum = <T>(list: T[], value: (item: T) => number) =>
  list.reduce((total, item) => total + value(item), 0);

export function createLedger(runs: Run[]) {
  const recordOf = (run: Run): RunRecord => ({
    run: run.id,
    line: run.line,
    state: 'waiting',
    reason: null,
    calls: run.calls.map((call) => ({
      stop: call.stop,
      plannedArriveS: call.arriveS,
      plannedDepartS: call.departS,
      arrivedS: null,
      departedS: null,
      skipped: null,
      alighted: 0,
      boarded: 0,
      denied: 0,
      load: 0,
    })),
    delayS: null,
    aboard: 0,
  });
  const records = runs.map(recordOf);
  /** Calls settled per run: the number of the call that is next or under way. */
  const at = records.map(() => 0);
  const active = (run: number) => {
    const record = records[run]!;
    if (record.state === 'done' || record.state === 'cancelled')
      throw new Error(`Run ${record.run} is ${record.state}`);
    return record;
  };
  const current = (run: number) => {
    const record = active(run);
    return { record, call: record.calls[at[run]!]! };
  };
  const settle = (run: number, record: RunRecord) => {
    if (++at[run]! === record.calls.length) record.state = 'done';
  };

  return {
    /** TASK-456: the next run, of a live edit. */
    add(run: Run) {
      records.push(recordOf(run));
      at.push(0);
    },
    /** A cancelled run that no vehicle had begun is to come again. */
    reinstate(run: number) {
      const record = records[run]!;
      if (record.state !== 'cancelled' || at[run] !== 0 || record.calls[0]!.arrivedS !== null)
        throw new Error(`Run ${record.run} is not to come again`);
      record.state = 'waiting';
      record.reason = null;
    },
    /** The vehicle stands at the run's next stop. */
    arrive(run: number, timeS: number, alighted = 0) {
      const { record, call } = current(run);
      if (call.arrivedS !== null) throw new Error(`Run ${record.run} stands at a stop`);
      if (alighted > record.aboard) throw new Error(`More alight than ride in run ${record.run}`);
      record.state = 'running';
      call.arrivedS = timeS;
      call.alighted = alighted;
      record.aboard -= alighted;
      call.load = record.aboard;
      record.delayS = timeS - call.plannedArriveS;
    },
    /** It leaves the stop, or at the last one its run is done. */
    depart(run: number, timeS: number, boarded = 0, denied = 0) {
      const { record, call } = current(run);
      if (call.arrivedS === null || timeS < call.arrivedS)
        throw new Error(`Run ${record.run} leaves a stop it has not reached`);
      call.departedS = timeS;
      call.boarded = boarded;
      call.denied = denied;
      record.aboard += boarded;
      call.load = record.aboard;
      record.delayS = timeS - call.plannedDepartS;
      settle(run, record);
    },
    skip(run: number, reason: string) {
      const { record, call } = current(run);
      if (call.arrivedS !== null) throw new Error(`Run ${record.run} stands at a stop`);
      call.skipped = reason;
      settle(run, record);
    },
    /** The rest of the run is lost; its riders stay counted as aboard. */
    cancel(run: number, reason: string) {
      const record = active(run);
      record.state = 'cancelled';
      record.reason = reason;
    },
    delayS: (run: number) => records[run]!.delayS,
    records: (): RunRecord[] =>
      records.map((record) => ({ ...record, calls: record.calls.map((call) => ({ ...call })) })),
    totals(): LedgerTotals {
      const calls = records.flatMap((record) => record.calls);
      const count = (state: RunRecord['state']) =>
        sum(records, (record) => Number(record.state === state));
      const served = sum(calls, (call) => Number(call.departedS !== null));
      const skipped = sum(calls, (call) => Number(call.skipped !== null));
      return {
        runs: records.length,
        waiting: count('waiting'),
        running: count('running'),
        done: count('done'),
        cancelled: count('cancelled'),
        calls: calls.length,
        served,
        skipped,
        open: calls.length - served - skipped,
        boarded: sum(calls, (call) => call.boarded),
        alighted: sum(calls, (call) => call.alighted),
        aboard: sum(records, (record) => record.aboard),
        denied: sum(calls, (call) => call.denied),
        delayS: sum(records, (record) => (record.state === 'done' ? (record.delayS ?? 0) : 0)),
      };
    },
  };
}
export type Ledger = ReturnType<typeof createLedger>;
