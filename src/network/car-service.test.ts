import { expect, test } from 'vitest';
import { createRandom } from '../geo/random';
import {
  inReach,
  reachAcross,
  reachLanes,
  strongParts,
  zoneEntries,
  type ZoneGraph,
} from './car-service';

test('strongParts numbers each strongly connected part among the nodes kept', () => {
  // 0 <-> 1 -> 2 <-> 3, 3 -> 4 (left out), 4 -> 0; 5 alone.
  const edges = [[1], [0, 2], [3], [2, 4], [0], []];
  const part = strongParts(edges, (node) => node !== 4);
  expect(part[0]).toBe(part[1]);
  expect(part[2]).toBe(part[3]);
  expect(part[0]).not.toBe(part[2]);
  expect(part[4]).toBe(-1);
  expect(part[5]).not.toBe(part[0]);
  expect(part[5]).not.toBe(part[2]);
  // Through the kept node 4, all of 0 to 4 are one part.
  const all = strongParts(edges, () => true);
  expect(new Set([0, 1, 2, 3, 4].map((n) => all[n])).size).toBe(1);
});

test('strongParts handles a long chain without recursion', () => {
  const n = 200_000;
  const edges = Array.from({ length: n }, (_, i) => [(i + 1) % n]);
  const part = strongParts(edges, () => true);
  expect(new Set(part).size).toBe(1);
});

/** Random lanes: mostly public, some closed, some in six zones on chains; a public ring through
 * many of them (a large strongly connected part) and random edges besides. */
function randomLanes(seed: number, n = 400) {
  const random = createRandom(seed);
  const zone = Int32Array.from({ length: n }, () => {
    const u = random.next();
    return u < 0.6 ? -1 : u < 0.7 ? -2 : Math.floor(random.next() * 6);
  });
  const zones = Array.from({ length: 6 }, (_, z) => [
    z,
    ...[0, 1, 2, 3, 4, 5].filter((y) => y !== z && random.next() < 0.2),
  ]);
  const edges = Array.from({ length: n }, () =>
    Array.from({ length: Math.floor(random.next() * 3) }, () => Math.floor(random.next() * n)),
  );
  const ring = [...zone.keys()].filter((l) => zone[l] === -1 && random.next() < 0.7);
  ring.forEach((l, i) => edges[l]!.push(ring[(i + 1) % ring.length]!));
  const g: ZoneGraph = { zone, zones };
  return { g, edges, random, n };
}

test('reachAcross reaches the lanes reachLanes does, sharing parts and a base', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { g, edges, random, n } = randomLanes(seed);
    const part = strongParts(edges, (l) => g.zone[l] === -1);
    const size = new Map<number, number>();
    for (const p of part) size.set(p, (size.get(p) ?? 0) + 1);
    const ofPart = new Map<number, Uint8Array>();
    const jump = (lane: number) => {
      const p = part[lane]!;
      if (p < 0 || size.get(p)! < 3) return null;
      if (!ofPart.has(p)) ofPart.set(p, reachLanes(g, [lane], edges));
      return ofPart.get(p)!;
    };
    const entries = zoneEntries(g, edges);
    const pick = (k: number) => Array.from({ length: k }, () => Math.floor(random.next() * n));
    for (let k = 0; k < 20; k++) {
      const seeds = pick(1 + Math.floor(random.next() * 4));
      const baseSeeds = pick(Math.floor(random.next() * 6));
      let own: ReadonlySet<number> = new Set();
      const base = {
        reached: reachLanes(g, baseSeeds, edges, (_, zones) => (own = zones)),
        own,
      };
      base.own = own;
      const expected = reachLanes(g, [...baseSeeds, ...seeds], edges);
      const across = reachAcross(g, seeds, edges, entries, jump, base);
      const alone = reachAcross(g, seeds, edges, entries, jump);
      const plain = reachLanes(g, seeds, edges);
      for (let l = 0; l < n; l++) {
        expect(inReach(across, l)).toBe(!!expected[l]);
        expect(inReach(alone, l)).toBe(!!plain[l]);
      }
    }
  }
});
