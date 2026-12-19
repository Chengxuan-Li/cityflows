import { describe, expect, it } from 'vitest';
import { circulationCore } from '../../src/network/parking-egress';
import { zoneCoreDelta } from '../../src/network/zone-delta';
import type { CompiledCity } from '../../src/network/types';

// A seeded generator, so a failure names its case.
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** A random lane graph: movements, side neighbours, two gateways' lanes. */
function graph(seed: number, n: number) {
  const r = random(seed);
  const lanes = Array.from({ length: n }, (_, idx) => ({ idx, left: -1, right: -1, lengthM: 50 }));
  for (let i = 0; i + 1 < n; i += 2)
    if (r() < 0.3) {
      lanes[i]!.left = i + 1;
      lanes[i + 1]!.right = i;
    }
  const outgoing = lanes.map((): number[] => []);
  for (let i = 0; i < n * 1.6; i++) {
    const a = Math.floor(r() * n),
      b = Math.floor(r() * n);
    if (a !== b) outgoing[a]!.push(b);
  }
  const incoming = lanes.map((): number[] => []);
  outgoing.forEach((tos, from) => tos.forEach((to) => incoming[to]!.push(from)));
  const connectors = [0, 1, 2, 3].map((i) => ({ lane: Math.floor(r() * n), idx: i }));
  const city = {
    lanes,
    connectors,
    places: [{ kind: 'gateway', connectorsIn: [0, 1], connectorsOut: [2, 3] }],
  } as unknown as CompiledCity;
  return { city, outgoing, incoming, r };
}

describe('TASK-523 zone core delta', () => {
  it('finds the same circulation core as a fresh pass for every zone it does not hand back', () => {
    let checked = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const n = 20 + (seed % 60);
      const { city, outgoing, incoming, r } = graph(seed, n);
      const base = Uint8Array.from({ length: n }, () => +(r() < 0.7));
      const delta = zoneCoreDelta(city, outgoing, incoming, base);
      expect(
        [...delta.coreBase.keys()].filter((i) => delta.coreBase[i]).sort((a, b) => a - b),
      ).toEqual(circulationCore(city, outgoing, incoming, base).sort((a, b) => a - b));
      for (let zone = 0; zone < 4; zone++) {
        const X = [...base.keys()].filter((i) => !base[i] && r() < 0.4);
        if (!X.length) continue;
        const result = delta.delta(X);
        const allowed = base.slice();
        for (const x of X) allowed[x] = 1;
        expect([...result.allowed]).toEqual([...allowed]);
        const expected = circulationCore(city, outgoing, incoming, allowed).sort((a, b) => a - b);
        if (result.shrunk) continue;
        checked++;
        const core = [...result.core.keys()].filter((i) => result.core[i]);
        expect(core, `seed ${seed} zone ${zone}`).toEqual(expected);
        expect([...result.newCore].sort((a, b) => a - b)).toEqual(
          expected.filter((i) => !delta.coreBase[i]),
        );
      }
    }
    expect(checked).toBeGreaterThan(500);
  });
});
