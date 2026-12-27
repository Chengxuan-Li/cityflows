import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readState, writeState } from '../../bench/state-cache';
import {
  decodeDayNetwork,
  decodeDaySlice,
  encodeDayNetwork,
  encodeDaySlice,
  type DayMeta,
  type SliceEntry,
} from '../../src/tiled/day';
import { decodeTiled } from '../../src/tiled/format';

// TASK-590 (docs/decisions/2026-12-27-day-demand.md): the state cache in parts.

const dir = mkdtempSync(join(tmpdir(), 't590-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('TASK-590 the day demand at 15 %', () => {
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
});
