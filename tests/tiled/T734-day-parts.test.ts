import { describe, expect, it } from 'vitest';
import { createRandom } from '../../src/geo/random';
import type { CoreRecords } from '../../src/tiled/core-run';
import {
  addDayRoads,
  countsAt,
  countsPath,
  createDayRoads,
  DAY_HEAD_PATH,
  dayPartFiles,
  decodeDayCounts,
  decodeDayHead,
  decodeDayNetwork,
  decodeDayPart,
  decodeDaySlice,
  encodeDayNetwork,
  encodeDaySlice,
  partPath,
  partsRecords,
  roadBlocks,
  roadsPath,
  sliceDay,
  sliceRecords,
  type DayMeta,
  type DayTripPath,
} from '../../src/tiled/day';
import { decodeTiled } from '../../src/tiled/format';

// TASK-734: a day's parts by block place every car as the whole slice does: all blocks' parts
// give the whole slice's cars, some blocks' (read with only their own roads) its cars on their
// roads, at every time and at the blocks' edges; the counts are the whole slice's.

const SLICE_S = 900;

/** A synthetic day: roads with successors (some very short, under the waits' snap), trips
 * walking them (now and then a jump that is no successor) with waits along the way. */
function syntheticDay(seed: number) {
  const random = createRandom(seed);
  const roads = 90;
  const ff = Float32Array.from({ length: roads }, () =>
    random.next() < 0.1 ? 0.03 : random.uniform(0.5, 40),
  );
  const next: number[][] = Array.from({ length: roads }, () =>
    Array.from({ length: 1 + Math.floor(random.next() * 3) }, () =>
      Math.floor(random.next() * roads),
    ),
  );
  const start = new Uint32Array(roads + 1);
  next.forEach((list, r) => (start[r + 1] = start[r]! + list.length));
  const successors = { start, to: Int32Array.from(next.flat()) };
  const paths: DayTripPath[] = [];
  for (let i = 0; i < 260; i++) {
    const route = [Math.floor(random.next() * roads)];
    const n = 2 + Math.floor(random.next() * 50);
    while (route.length < n)
      route.push(
        random.next() < 0.03
          ? Math.floor(random.next() * roads)
          : random.pick(next[route.at(-1)!]!),
      );
    let total = 0;
    for (const r of route) total += ff[r]!;
    total -= ff[route.at(-1)!]! * random.next();
    const departS = random.uniform(0, 4 * SLICE_S);
    const t = [departS];
    const c = [0];
    while (c.at(-1)! < total) {
      const dt = random.uniform(0.5, 30);
      const wait = random.next() < 0.15;
      t.push(t.at(-1)! + dt);
      c.push(wait ? c.at(-1)! : Math.min(total, c.at(-1)! + dt * random.uniform(0.2, 1.1)));
    }
    paths.push({ roads: route, departS, t, c });
  }
  const sliced = sliceDay(paths, ff, SLICE_S);
  const meta: DayMeta = {
    startS: 0,
    endS: 86_400,
    sliceS: SLICE_S,
    slices: sliced.entries.length,
    seamS: 0,
    dtS: 0.1,
    sampleS: 1,
    toleranceS: 0.25,
    trips: paths.length,
    departedBefore: sliced.departedBefore,
    doneBefore: sliced.doneBefore,
    source: {},
  };
  const network = decodeDayNetwork(
    decodeTiled(
      encodeDayNetwork({
        meta,
        freeFlowS: ff,
        recordCell: Int32Array.from({ length: roads }, (_, r) => (r % 7 ? r % 11 : -1)),
        neighbours: [[1], [0]],
        hulls: [[{ x: 0, y: 0 }], [{ x: 1, y: 1 }]],
        successors,
      }),
    ),
  );
  const slices = sliced.entries
    .map((entries, k) =>
      decodeDaySlice(decodeTiled(encodeDaySlice(k, k * SLICE_S, entries, successors)), network),
    )
    .filter((s) => s.count);
  // Roads in map tiles of a 6 by 6 grid, blocks of 2 by 2 tiles.
  const tiles = Array.from(
    { length: roads },
    () => `${Math.floor(random.next() * 6)}-${Math.floor(random.next() * 6)}`,
  );
  return { network, slices, ...roadBlocks(tiles, 2), random };
}

const fields = ['id', 'road', 'along', 'next', 'cell', 'waiting', 'delayS'] as const;
/** The whole slice's records that `keep` keeps. */
function kept(r: CoreRecords, keep: (i: number) => boolean) {
  const idx = Array.from({ length: r.count }, (_, i) => i).filter(keep);
  return Object.fromEntries(fields.map((f) => [f, idx.map((i) => r[f][i]!)]));
}
const asLists = (r: CoreRecords) => Object.fromEntries(fields.map((f) => [f, Array.from(r[f])]));

describe('T734 day parts', () => {
  it('T734-parts the parts give the whole slice cars, by block, and its counts', () => {
    const { network, slices, blocks, blockOf, random } = syntheticDay(734);
    const files = new Map(
      [...dayPartFiles(network, slices, blocks, blockOf, 2)].map(({ path, raw }) => [
        path,
        decodeTiled(raw),
      ]),
    );
    const head = decodeDayHead(files.get(DAY_HEAD_PATH)!);
    expect(head.meta.blocks).toEqual(blocks);
    expect(head.meta.roads).toBe(network.roadFreeFlowS.length);
    const all = createDayRoads(head.meta.roads, head.meta.edges);
    for (const b of blocks) addDayRoads(all, files.get(roadsPath(b))!);
    expect(Array.from(all.roadFreeFlowS)).toEqual(Array.from(network.roadFreeFlowS));
    expect(Array.from(all.recordCell)).toEqual(Array.from(network.recordCell));
    let cars = 0;
    let edges = 0;
    for (const slice of slices) {
      const k = slice.slice;
      const present = head.blocksOf(k);
      const subset = new Set(blocks.filter((_, b) => b % 2 === k % 2));
      const some = createDayRoads(head.meta.roads, head.meta.edges);
      for (const b of subset) addDayRoads(some, files.get(roadsPath(b))!);
      const cursor = (n: number) => ({
        key: new Int32Array(n),
        road: new Int32Array(n),
        atS: -Infinity,
      });
      const allParts = [...present].map((b) => {
        const part = decodeDayPart(files.get(partPath(k, b))!, all);
        return { part, cursor: cursor(part.count) };
      });
      const someParts = [...present]
        .filter((b) => subset.has(b))
        .map((b) => {
          const part = decodeDayPart(files.get(partPath(k, b))!, some);
          return { part, cursor: cursor(part.count) };
        });
      const counts = decodeDayCounts(files.get(countsPath(k))!);
      const whole = cursor(slice.count);
      const times = [0, 1e-4, SLICE_S - 1e-3];
      for (let s = random.uniform(0, 0.4); s < SLICE_S; s += 2.3) times.push(s);
      for (let j = 0; j < slice.t.length; j += 3)
        for (const d of [-1e-4, 0, 1e-4])
          if (slice.t[j]! + d >= 0 && slice.t[j]! + d < SLICE_S) times.push(slice.t[j]! + d);
      times.sort((a, b) => a - b);
      for (const s of times) {
        const timeS = k * SLICE_S + s;
        const w = sliceRecords(slice, network, timeS, whole);
        expect(asLists(partsRecords(allParts, all, timeS))).toEqual(asLists(w));
        const inSome = (i: number) => subset.has(blocks[blockOf[w.road[i]!]!]!);
        expect(asLists(partsRecords(someParts, some, timeS))).toEqual(kept(w, inSome));
        expect(countsAt(counts, s)).toEqual({
          departed: w.departed,
          done: w.done,
          onRoad: w.count,
        });
        cars += w.count;
        // Cars on a road whose route goes on into another block: at a block's edge.
        for (let i = 0; i < w.count; i++)
          if (w.next[i]! >= 0 && blockOf[w.next[i]!] !== blockOf[w.road[i]!]) edges++;
      }
    }
    expect(cars).toBeGreaterThan(10_000);
    expect(edges).toBeGreaterThan(1_000);
  });
});
