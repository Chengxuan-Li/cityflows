import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readState, writeState } from '../../bench/state-cache';
import {
  commuteOut,
  dayTrips,
  hourlyShares,
  PEAK_DAY,
  SPREAD_DAY,
  SPREAD_WORK_OUT,
  WEEKDAY_PROFILE,
} from '../../src/demand/day';
import type { DemandPlace } from '../../src/demand/regional';
import { createRandom } from '../../src/geo/random';
import {
  decodeDayNetwork,
  decodeDaySlice,
  encodeDayNetwork,
  encodeDaySlice,
  type DayMeta,
  type SliceEntry,
} from '../../src/tiled/day';
import { decodeTiled } from '../../src/tiled/format';
import { createCarLines, placeCars, type RoadLines } from '../../src/tiled/cars';

// TASK-590 (docs/decisions/2026-12-27-day-demand.md): the day's car commute with its peak, the
// state cache in parts, the slices in turns and the 3D cars kept by snapshot and tile.

const dir = mkdtempSync(join(tmpdir(), 't590-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** TASK-587's plain region of 40 km (T587): 2,000 places, 20,000 persons. */
function region() {
  const r = createRandom(5);
  const kinds = ['residential', 'work', 'retail', 'school', 'other'] as const;
  const places: DemandPlace[] = Array.from({ length: 2000 }, (_, i) => ({
    id: `p:${i}`,
    kind: kinds[i % 5]!,
    centroid: { x: r.uniform(0, 40000), y: r.uniform(0, 40000) },
    population: 100,
    jobs: 50,
    attraction: 10,
  }));
  const persons = Array.from({ length: 20000 }, (_, i) => ({
    id: `person:${i}`,
    homePlaceId: `p:${5 * (i % 400)}`,
    workPlaceId: `p:${5 * ((i * 7) % 400) + 1}`,
  }));
  return { places, persons };
}

const correlation = (a: readonly number[], b: readonly number[]) => {
  const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;
  const [ma, mb] = [mean(a), mean(b)];
  let [num, da, db] = [0, 0, 0];
  a.forEach((x, i) => {
    num += (x - ma) * (b[i]! - mb);
    da += (x - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  });
  return num / Math.sqrt(da * db);
};

describe('TASK-590 the day demand at 15 %', () => {
  it('T590-commute the car commute peaks in the morning; the rest of the day is as before', () => {
    const out = commuteOut(0.75, 7.4, 0.55);
    expect(out).toHaveLength(96);
    expect(out.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    // Its quarter hour at most is 07:15 to 07:30; 07:00 to 08:00 holds over half of it.
    expect(out.indexOf(Math.max(...out))).toBe(29);
    expect(out.slice(28, 32).reduce((a, b) => a + b, 0)).toBeGreaterThan(0.5);
    // With no core it is the hourly weights before, a quarter of each hour's to each quarter.
    const total = SPREAD_WORK_OUT.reduce((a, b) => a + b, 0);
    commuteOut(0, 7.4, 0.55).forEach((v, k) =>
      expect(v).toBeCloseTo(SPREAD_WORK_OUT[Math.floor(k / 4)]! / total / 4, 12),
    );
    expect(PEAK_DAY.workOut).toEqual(out);
    expect({
      ...PEAK_DAY,
      workOut: SPREAD_DAY.workOut,
      fullTimeS: SPREAD_DAY.fullTimeS,
    }).toEqual(SPREAD_DAY);

    const { places, persons } = region();
    const spread = dayTrips(places, persons, () => true, 1, SPREAD_DAY);
    const day = dayTrips(places, persons, () => true, 1, PEAK_DAY);
    // The same persons make nearly as many trips (a tour fits the day or not by its times).
    expect(Math.abs(day.length / spread.length - 1)).toBeLessThan(0.02);
    const shares = hourlyShares(day.map((t) => t.departS));
    const profile = WEEKDAY_PROFILE.map((v) => v / WEEKDAY_PROFILE.reduce((a, b) => a + b, 0));
    // The morning's hour is the day's, well above the survey's; the way home makes the afternoon's
    // the second; the middle of the day and the night keep their shape.
    expect(shares.indexOf(Math.max(...shares))).toBe(7);
    expect(shares[7]).toBeGreaterThan(0.12);
    const afternoon = Math.max(...shares.slice(15, 19));
    expect(afternoon).toBeGreaterThan(Math.max(...shares.slice(10, 14)));
    expect(shares.slice(0, 5).reduce((a, b) => a + b, 0)).toBeLessThan(0.03);
    expect(correlation(shares, profile)).toBeGreaterThan(0.8);
    // A person's day is still the person's alone.
    const alone = dayTrips(places, [persons[77]!], () => true, 1, PEAK_DAY);
    expect(alone).toEqual(day.filter((t) => t.personId === persons[77]!.id));
  });

  it('T590-state the state cache comes back whole, long arrays, maps and records in chunks', () => {
    const lanes = Array.from({ length: 45_001 }, (_, i) => ({
      idx: i,
      road: i >> 1,
      points: [{ x: i, y: -i }],
    }));
    const places = Object.fromEntries(
      Array.from({ length: 21_000 }, (_, i) => [`p:${i}`, { kind: 'residential', population: i }]),
    );
    const state = {
      project: { city: { places, name: 'town' }, scenarios: [{ seed: 3 }] },
      compiled: {
        version: 7,
        lanes,
        index: {
          lane: new Map(lanes.map((l) => [`l:${l.idx}`, l.idx])),
          node: new Map([['n', 0]]),
        },
        spatial: { data: new Float64Array([1, 2, 3]).buffer },
        offsets: Int32Array.from({ length: 30_000 }, (_, i) => i * 3),
        deep: { a: { b: { c: { d: { e: { f: { g: [1, 2] } } } } } } },
        empty: [],
        nothing: null,
      },
    };
    const path = join(dir, 'state.bin');
    expect(writeState(path, state)).toBeGreaterThan(0);
    const back = readState(path) as typeof state;
    expect(back).toEqual(state);
    expect(back.compiled.index.lane).toBeInstanceOf(Map);
    expect(back.compiled.index.lane.get('l:45000')).toBe(45_000);
    expect(back.compiled.offsets).toBeInstanceOf(Int32Array);
    expect(back.compiled.lanes).toHaveLength(45_001);
  });

  it('T590-turns a slice in turns decodes to the roads it lists in full, escapes and all', () => {
    // A grid of 30 x 30 roads, each leading to the next two and one far off.
    const roads = 900;
    const start = [0];
    const to: number[] = [];
    for (let r = 0; r < roads; r++) {
      to.push((r + 1) % roads, (r + 31) % roads, (r * 7 + 400) % roads);
      start.push(to.length);
    }
    const successors = { start, to };
    const meta = { startS: 0, endS: 86_400, sliceS: 900, slices: 96 } as unknown as DayMeta;
    const input = {
      meta,
      freeFlowS: Array.from({ length: roads }, (_, r) => 5 + (r % 13)),
      recordCell: new Int32Array(roads).fill(-1),
      neighbours: [[]],
      hulls: [[{ x: 0, y: 0 }]],
    };
    const plain = decodeDayNetwork(decodeTiled(encodeDayNetwork(input)));
    const turned = decodeDayNetwork(decodeTiled(encodeDayNetwork({ ...input, successors })));
    expect(plain.successors).toBeNull();
    expect([...turned.successors!.to]).toEqual(to);
    expect([...turned.successors!.start]).toEqual(start);
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const entries: SliceEntry[] = Array.from({ length: 400 }, (_, i) => {
      const route = [Math.floor(next() * roads)];
      for (let k = 0, n = 1 + Math.floor(next() * 40); k < n; k++) {
        const r = route.at(-1)!;
        // One in fifty turns off the graph (an escape).
        route.push(next() < 0.02 ? (r + 5) % roads : to[start[r]! + Math.floor(next() * 3)]!);
      }
      return {
        id: 3 * i + 1,
        flags: i % 16,
        lagS: next() * 100,
        roads: route,
        t: [0, 450.5, 900],
        c: [0, 12.3, 40.1],
      };
    });
    const a = decodeDaySlice(decodeTiled(encodeDaySlice(5, 4500, entries)), plain);
    const bytes = encodeDaySlice(5, 4500, entries, successors);
    const b = decodeDaySlice(decodeTiled(bytes), turned);
    expect([...b.roads]).toEqual(entries.flatMap((e) => e.roads as number[]));
    expect([...b.roads]).toEqual([...a.roads]);
    expect([...b.cum]).toEqual([...a.cum]);
    expect([...b.t]).toEqual([...a.t]);
    expect([...b.id]).toEqual(entries.map((e) => e.id));
    expect(bytes.byteLength).toBeLessThan(encodeDaySlice(5, 4500, entries).byteLength);
    // A slice in turns needs the network's successors.
    expect(() => decodeDaySlice(decodeTiled(bytes), plain)).toThrow(/successors/);
  });

  it('T590-cars the cars kept by snapshot and tile are those placed afresh, frame after frame', () => {
    // Ten tiles of ten roads, each road a line 100 m east from (x, y); 5,000 records on them.
    const roadTile: (RoadLines | null)[] = [];
    const roadLine = new Map<number, number>();
    for (let t = 0; t < 10; t++) {
      const xy: number[] = [];
      const offsets = [0];
      const cum: number[] = [];
      for (let l = 0; l < 10; l++) {
        const [x, y] = [t * 1000 + l * 50, l * 30];
        xy.push(x, y, x + 100, y);
        cum.push(0, 100);
        offsets.push(xy.length / 2);
      }
      const tile = {
        offsets: Uint32Array.from(offsets),
        xy: Float32Array.from(xy),
        cum: Float32Array.from(cum),
      };
      for (let l = 0; l < 10; l++) {
        roadTile[t * 10 + l] = tile;
        roadLine.set(t * 10 + l, l);
      }
    }
    roadTile[57] = null; // a road whose tile is not loaded
    const records = (k: number) => ({
      count: 5000,
      road: Int32Array.from({ length: 5000 }, (_, i) => (i * 37 + k) % 100),
      along: Float32Array.from({ length: 5000 }, (_, i) => ((i * 13 + k) % 100) / 100),
    });
    const skip = Uint8Array.from({ length: 5000 }, (_, i) => Number(i % 97 === 0));
    const sorted = (n: number, record: Int32Array, matrix: Float32Array) =>
      [...record.subarray(0, n)]
        .map((r, k) => [r, matrix[16 * k + 12]!, matrix[16 * k + 14]!] as const)
        .sort((a, b) => a[0] - b[0]);
    const lines = createCarLines();
    for (const view of [
      {
        shows: (x: number) => x > 2500 && x < 6200,
        box: (b: Float64Array) => b[2]! > 2500 && b[0]! < 6200,
      },
      { shows: (x: number) => x < 900, box: (b: Float64Array) => b[0]! < 900 },
    ])
      for (const k of [0, 1]) {
        // A snapshot's records over three frames: its first places each, the others by tile.
        const r = records(k);
        for (let frame = 0; frame < 3; frame++) {
          const [m1, r1, m2, r2] = [
            new Float32Array(16 * 5000),
            new Int32Array(5000),
            new Float32Array(16 * 5000),
            new Int32Array(5000),
          ];
          const fresh = placeCars(
            r,
            roadTile,
            roadLine,
            skip,
            0,
            m1,
            r1,
            undefined,
            undefined,
            view.shows,
          );
          const kept = placeCars(
            r,
            roadTile,
            roadLine,
            skip,
            0,
            m2,
            r2,
            undefined,
            undefined,
            view.shows,
            lines,
            view.box,
          );
          expect(kept).toBe(fresh);
          expect(sorted(kept, r2, m2)).toEqual(sorted(fresh, r1, m1));
        }
      }
    // The same records object: the second frame on is by tile (only the boxes that show).
    const r = records(2);
    const out = [new Float32Array(16 * 5000), new Int32Array(5000)] as const;
    const box = (b: Float64Array) => b[0]! < 900;
    placeCars(
      r,
      roadTile,
      roadLine,
      null,
      0,
      out[0],
      out[1],
      undefined,
      undefined,
      () => true,
      lines,
      box,
    );
    expect(lines.groups!.size).toBe(10);
    const n = placeCars(
      r,
      roadTile,
      roadLine,
      null,
      0,
      out[0],
      out[1],
      undefined,
      undefined,
      () => true,
      lines,
      box,
    );
    expect(n).toBe(500);
  });
});
