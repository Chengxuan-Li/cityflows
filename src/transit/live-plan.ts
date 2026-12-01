import type { CTransit } from '../network';
import type { Disruption } from '../schema';
import { busTimes, chainRuns, planOperations, type Block, type Run } from './blocks';
import type { RunRecord } from './ledger';

// TASK-456: what an edit of a line's windows changes while its buses run. A bus keeps the run it is
// on, or drives to the first stop of; what follows that run is a block not started. The runs no bus
// has begun follow the new plan, chained as the plan's blocks are: by the line's buses on the road from
// where their run ends, and by its others from where a block starts. Until they have come round to
// it, a departure may find none of them there: it is cancelled.

/** Why a run that no bus has begun may come back with a later edit. */
const withdrawn = ['replanned', 'cancelled', 'line_removed'];

export interface LiveDay {
  timeS: number;
  runs: Run[];
  blocks: Block[];
  records: RunRecord[];
  /** A bus is on it, drives to its first stop, or has been. */
  begun(run: number): boolean;
  /** The run a block's bus is on; null off the road, and on its way there. */
  under(block: Block): Run | null;
  /** Its bus is lost or stuck, or has no place in its depot. */
  unusable(block: Block): boolean;
}

/** `like`: a run of its pattern; `known`: the run itself, if the day has had it. */
export interface PlannedRun {
  id: string;
  departS: number;
  like: Run;
  known?: Run;
}

export interface LineReplan {
  /** Runs that are in the plan no more. */
  withdraw: Run[];
  /** Runs that no bus can be at the first stop of in time. */
  missed: PlannedRun[];
  /** The line's buses, with the runs each takes from here on. */
  blocks: { block: Block; runs: PlannedRun[] }[];
}

/** Whether a disruption takes a departure. */
export const cancels = (disruptions: Disruption[], line: string, departS: number) =>
  disruptions.some(
    (d) => d.kind === 'cancelTrips' && d.line === line && d.fromS <= departS && departS < d.toS,
  );

/** The lines whose runs to come are others in the plan `next`; null if one has more blocks there than
 * buses here, or runs of a pattern that had none. A line that is off or gone is not asked. */
export function replanLines(
  next: CTransit | undefined,
  loaded: CTransit,
  { timeS, runs, blocks, records, begun, under, unusable }: LiveDay,
): LineReplan[] | null {
  if (!next) return [];
  const times = busTimes(next);
  const plan = planOperations(next, times);
  const known = new Map(runs.map((run) => [run.id, run]));
  const result: LineReplan[] = [];
  for (const line of next.lines) {
    if (line.off.length) continue;
    const own = loaded.index.line.get(line.id) ?? -1;
    const taken = ({ departS }: Run) => cancels(next.disruptions, line.id, departS);
    const isOpen = ({ idx }: Run) => records[idx]!.state === 'waiting' && !begun(idx);
    const live = runs.filter((run) => run.line === own && isOpen(run) && !taken(run));
    const wanted = plan.runs.filter((run) => {
      if (run.line !== line.idx || taken(run)) return false;
      const is = known.get(run.id);
      if (is && isOpen(is)) return true;
      const back = !is || (!begun(is.idx) && withdrawn.includes(records[is.idx]!.reason ?? ''));
      return back && run.departS >= timeS;
    });
    const ids = new Set(wanted.map(({ id }) => id));
    const withdraw = live.filter(({ id }) => !ids.has(id));
    if (!withdraw.length && live.length === wanted.length) continue;

    const onward = new Map<Block, PlannedRun[]>();
    const missed: PlannedRun[] = [];
    const out: Parameters<typeof chainRuns>[4] = [];
    const fresh: Block[] = [];
    for (const block of blocks) {
      if (block.line !== own || unusable(block)) continue;
      onward.set(block, []);
      const run = under(block);
      if (!run) fresh.push(block);
      else {
        const pattern = next.index.pattern.get(loaded.patterns[run.pattern]!.id);
        if (pattern !== undefined) out.push({ block, pattern, endS: run.endS });
      }
    }
    const buses = blocks.filter((block) => block.line === own).length;
    if (plan.blocks.filter((block) => block.line === line.idx).length > buses) return null;
    const like = (run: Run) => {
      const pattern = loaded.index.pattern.get(next.patterns[run.pattern]!.id);
      return runs.find((r) => r.pattern === pattern && r.line === own);
    };
    if (!wanted.every(like)) return null;
    chainRuns(next, times, line, wanted, out, (run, ready) => {
      const block = ready?.block ?? fresh.shift() ?? null;
      const { id, departS } = run;
      const runs = block ? onward.get(block)! : missed;
      runs.push({ id, departS, like: like(run)!, known: known.get(id) });
      return block;
    });
    const taking = [...onward].map(([block, runs]) => ({ block, runs }));
    result.push({ withdraw, missed, blocks: taking });
  }
  return result;
}

/** A run that departs at another time, as the others of its pattern. */
export function runLike(like: Run, idx: number, id: string, departS: number): Run {
  const byS = departS - like.departS;
  const calls = like.calls.map((call) => ({
    ...call,
    arriveS: call.arriveS + byS,
    departS: call.departS + byS,
  }));
  return { ...like, idx, id, departS, calls, endS: like.endS + byS };
}
