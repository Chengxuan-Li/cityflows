/**
 * Traffic cells, the demo camera's stage-1 puppets (note section 20): where the cell records of
 * the activated cells are drawn, by rule from the coarse state, never written back.
 *
 * Each record has a lane (the one its next movement leaves from) and a place on its lane and that
 * movement's path at free flow (`freeM`: how far the cell clock has taken it, so that it reaches
 * its exit road's end when it falls due). On each lane the records go in order, the one further on
 * first (then by due time and id), and each keeps at least the length of the one ahead plus
 * `gapM` behind it, so no two overlap. A record waiting in its exit's queue (FIFO) stands at its
 * exit road's end, so the queue packs back from the stop line. `limitM`: how far a record may go
 * (its lane's stop line while its movement's signal is not green); those it holds are `held`.
 * Places below 0 stand back past the lane's start (a queue longer than its road).
 */
export interface PuppetEntry {
  id: number;
  lane: number;
  freeM: number;
  limitM: number;
  lengthM: number;
  dueS: number;
}

export const PUPPET_GAP_M = 2;
/** At most this many puppets a snapshot. */
export const PUPPET_CAP = 3000;

export function packPuppets(entries: readonly PuppetEntry[], gapM = PUPPET_GAP_M) {
  const order = entries.map((_, i) => i);
  order.sort((a, b) => {
    const p = entries[a]!,
      q = entries[b]!;
    return p.lane - q.lane || q.freeM - p.freeM || p.dueS - q.dueS || p.id - q.id;
  });
  const atM = new Float64Array(entries.length);
  const held = new Uint8Array(entries.length);
  let lane = NaN;
  let backM = Infinity;
  for (const i of order) {
    const entry = entries[i]!;
    if (entry.lane !== lane) backM = Infinity;
    lane = entry.lane;
    const free = Math.min(entry.freeM, entry.limitM);
    const at = Math.min(free, backM);
    held[i] = Number(entry.freeM > entry.limitM && at === entry.limitM);
    atM[i] = at;
    backM = at - entry.lengthM - gapM;
  }
  return { atM, held };
}
