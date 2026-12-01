import type { CTransit } from '../network';
import type { Service } from '../schema';
import type { RunTimes } from './mover';

// TASK-450: runs and blocks, derived from the compiled plan and the movers' planned times. Pure and
// in index order: the same plan gives the same runs and blocks, and nothing here is saved.

export const blockDefaults = {
  /** The least wait between two runs of a vehicle, where the pattern names none. Assumed. */
  layoverS: 180,
};

export interface RunCall {
  stop: number;
  arriveS: number;
  departS: number;
}
/** One trip over a pattern. */
export interface Run {
  idx: number;
  /** `<pattern>@<departure>`, so an edit of another run keeps it. */
  id: string;
  line: number;
  pattern: number;
  departS: number;
  /** Planned: the dwell at a stop is its least dwell, after the arrival. At the first stop it
   * lies before the departure and is not part of the run. */
  calls: RunCall[];
  endS: number;
}

/** The trips one vehicle makes, from its depot or off the map. */
export interface Block {
  idx: number;
  id: string; // `<line>/<number within the line>`
  line: number;
  runs: number[];
  /** Before each run but the first: the way round, and the wait after it. */
  turns: { turnS: number; layoverS: number }[];
  startS: number;
  endS: number;
}

export interface Operations {
  runs: Run[];
  blocks: Block[];
  /** Patterns no mover gave times for, so without runs. */
  untimed: number[];
}

/** Free flow over the compiled legs, for bus patterns. */
export function busTimes(transit: CTransit): RunTimes {
  return {
    legsS(idx) {
      const pattern = transit.patterns[idx]!;
      if (transit.lines[pattern.line]!.mode !== 'bus') return null;
      return pattern.legs.map(({ driveS }) => driveS);
    },
    turnS: (idx) =>
      (transit.patterns[idx]!.turn?.legs ?? []).reduce((sum, { driveS }) => sum + driveS, 0),
  };
}

export function departures(service: Service): number[] {
  if (service.kind === 'trips') return service.departS;
  return service.windows.flatMap(({ fromS, toS, headwayS }) =>
    Array.from({ length: Math.ceil((toS - fromS) / headwayS) }, (_, i) => fromS + i * headwayS),
  );
}

export function planOperations(transit: CTransit, times: RunTimes): Operations {
  const untimed: number[] = [];
  const runs: Run[] = transit.patterns.flatMap((pattern) => {
    const legsS = times.legsS(pattern.idx);
    if (!legsS) {
      untimed.push(pattern.idx);
      return [];
    }
    return departures(pattern.service).map((departS): Run => {
      let atS = departS;
      const calls = pattern.stops.map(({ stop, minDwellS }, i): RunCall => {
        if (i === 0) return { stop, arriveS: departS, departS };
        const arriveS = atS + legsS[i - 1]!;
        atS = arriveS + minDwellS;
        return { stop, arriveS, departS: atS };
      });
      const id = `${pattern.id}@${departS}`;
      const { line, idx } = pattern;
      return { idx: -1, id, line, pattern: idx, departS, calls, endS: atS };
    });
  });
  runs.sort((a, b) => a.departS - b.departS || a.pattern - b.pattern);
  runs.forEach((run, idx) => (run.idx = idx));

  const blocks: Block[] = [];
  const byLine = transit.lines.map((): Run[] => []);
  for (const run of runs) byLine[run.line]!.push(run);
  for (const line of transit.lines) {
    // Vehicles at the first stop of each of the line's patterns, or on their way there.
    const waiting = new Map<number, { block: Block; arrivedS: number; readyS: number }[]>();
    let count = 0;
    for (const run of byLine[line.idx]!) {
      const here = waiting.get(run.pattern) ?? [];
      // The one ready first has waited longest, so vehicles leave in the order they came.
      const next = here
        .filter(({ readyS }) => readyS <= run.departS)
        .sort((a, b) => a.readyS - b.readyS || a.block.idx - b.block.idx)[0];
      let block: Block;
      if (next) {
        here.splice(here.indexOf(next), 1);
        block = next.block;
        block.turns.push({
          turnS: next.arrivedS - block.endS,
          layoverS: run.departS - next.arrivedS,
        });
        block.runs.push(run.idx);
        block.endS = run.endS;
      } else {
        block = {
          idx: -1,
          id: `${line.id}/${count++}`,
          line: line.idx,
          runs: [run.idx],
          turns: [],
          startS: run.departS,
          endS: run.endS,
        };
        block.idx = blocks.push(block) - 1;
      }
      const pattern = transit.patterns[run.pattern]!;
      if (!pattern.turn) continue;
      const at = line.patterns.indexOf(run.pattern);
      const onward = line.patterns[(at + 1) % line.patterns.length]!;
      const arrivedS = run.endS + times.turnS(run.pattern);
      const readyS = arrivedS + (pattern.layoverS ?? blockDefaults.layoverS);
      if (!waiting.has(onward)) waiting.set(onward, []);
      waiting.get(onward)!.push({ block, arrivedS, readyS });
    }
  }
  return { runs, blocks, untimed };
}
