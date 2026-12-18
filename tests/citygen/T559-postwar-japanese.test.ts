import { describe, expect, test } from 'vitest';
import { generate, morphologyOf, paramsOf } from '../../src/citygen/morphology/generate';
import { blocksOf } from '../../src/citygen/morphology/network';
import { subdivide } from '../../src/citygen/morphology/parcels';
import { createRandom } from '../../src/geo/random';
import {
  dist,
  overlapArea,
  polylineLength,
  segmentDistance,
  signedArea,
} from '../../src/citygen/morphology/geometry';
import { ringDistance } from '../../src/citygen/morphology/site';
import { builtMorphologies } from '../../src/citygen/morphology/registry';
import type { Generated } from '../../src/citygen/morphology/types';
import { limit } from '../timeouts';

// TASK-559: the UK post-war estate and the Japanese neighbourhood. The shared invariants (plots
// and footprints clean, apart, clear of the streets, the same plan twice) are T556's, which runs
// every built morphology; these are each one's own rules.

const tag = (b: Generated['buildings'][number], k: string) => new Map(b.tags).get(k);
const median = (xs: number[]) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)]!;

test('both are built', () => {
  const ids = builtMorphologies().map((m) => m.id);
  expect(ids).toContain('uk-postwar');
  expect(ids).toContain('japanese');
});

describe('uk-postwar', () => {
  const size = morphologyOf('uk-postwar').sizeM;
  // TASK-568: footpaths between neighbouring closes, from the road to the next street; nothing is
  // built on them.
  test(
    'footpaths between the closes, kept clear of buildings',
    () => {
      let paths = 0;
      for (const seed of [1, 2, 3]) {
        const g = generate({ morphology: 'uk-postwar', seed, styleSeed: 1, sizeM: size });
        const pts = g.network.points;
        for (const s of g.network.streets) {
          if (s.role !== 'footway') continue;
          paths++;
          const a = pts[s.nodes[0]!]!,
            b = pts[s.nodes.at(-1)!]!;
          expect(dist(a, b)).toBeGreaterThan(25);
          // Both ends on another street.
          for (const end of [s.nodes[0]!, s.nodes.at(-1)!])
            expect(g.network.streets.some((o) => o !== s && o.nodes.includes(end))).toBe(true);
          for (const bld of g.buildings)
            for (let k = 0; k < bld.ring.length; k++) {
              const p = bld.ring[k]!,
                q = bld.ring[(k + 1) % bld.ring.length]!;
              expect(segmentDistance(p, q, a, b), `seed ${seed} ${bld.role}`).toBeGreaterThan(1.5);
            }
        }
      }
      expect(paths).toBeGreaterThan(5);
    },
    limit(60_000),
  );
  // TASK-568: a close joined a centimetre from a vertex of its road got no node on it and was left
  // unjoined (1,000 m, seed 2), its superblock then without a lot.
  test(
    'every street is joined to the rest',
    () => {
      for (const [sizeM, seed] of [
        [1000, 2],
        [700, 1],
        [1200, 3],
      ] as const) {
        const g = generate({ morphology: 'uk-postwar', seed, styleSeed: 1, sizeM });
        const parent = g.network.points.map((_, i) => i);
        const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
        for (const s of g.network.streets)
          for (const n of s.nodes.slice(1)) parent[find(n)] = find(s.nodes[0]!);
        const roots = new Set(g.network.streets.map((s) => find(s.nodes[0]!)));
        expect(roots.size, `${sizeM} m seed ${seed}`).toBe(1);
      }
    },
    limit(60_000),
  );
  test(
    'an estate of closes and crescents: towers, slabs, terraces, lock-ups and a parade',
    () => {
      for (const seed of [1, 2, 3]) {
        const g = generate({ morphology: 'uk-postwar', seed, styleSeed: 1, sizeM: size });
        const roles = g.network.streets.map((s) => s.role);
        expect(roles.filter((r) => r === 'cul-de-sac').length, `seed ${seed}`).toBeGreaterThan(8);
        // A crescent leaves its road and comes back to it: both ends on one other street.
        const crescents = g.network.streets.filter((s) => s.name.endsWith(' Crescent'));
        expect(crescents.length, `seed ${seed}`).toBeGreaterThan(1);
        const count = (role: string) => g.buildings.filter((b) => b.role === role).length;
        expect(count('townhouse'), `seed ${seed}`).toBeGreaterThan(100);
        expect(count('garage'), `seed ${seed}`).toBeGreaterThan(10);
        expect(count('shop'), `seed ${seed}`).toBe(1);
        expect(count('tower') + count('slab'), `seed ${seed}`).toBeGreaterThan(0);
        for (const b of g.buildings) {
          const levels = Number(tag(b, 'building:levels'));
          if (b.role === 'tower') expect(levels).toBeGreaterThanOrEqual(12);
          if (b.role === 'slab') expect(levels).toBeGreaterThanOrEqual(6);
          if (b.role === 'tower' || b.role === 'slab') expect(tag(b, 'roof:shape')).toBe('flat');
          if (b.role === 'garage') expect(tag(b, 'building')).toBe('garages');
        }
        // Lock-ups 2.6 m a bay: a row's area is a whole number of bays.
        for (const b of g.buildings.filter((x) => x.role === 'garage')) {
          const bays = signedArea(b.ring) / (2.6 * 5.4);
          expect(Math.abs(bays - Math.round(bays))).toBeLessThan(0.01);
        }
        // Terraces are rows: most houses share a wall.
        const houses = g.buildings.filter((b) => b.role === 'townhouse');
        expect(houses.filter((b) => b.attached).length / houses.length).toBeGreaterThan(0.5);
      }
    },
    limit(60_000),
  );

  test('towers and slabs keep their daylight spacing', () => {
    const g = generate({ morphology: 'uk-postwar', seed: 2, styleSeed: 1, sizeM: size });
    const high = g.buildings.filter((b) => b.role === 'tower' || b.role === 'slab');
    const S = morphologyOf('uk-postwar').defaults.highRiseSpacing!;
    for (let i = 0; i < high.length; i++)
      for (let j = i + 1; j < high.length; j++)
        expect(ringDistance(high[i]!.ring, high[j]!.ring)).toBeGreaterThanOrEqual(0.8 * S - 1e-6);
  });
});

describe('japanese', () => {
  const size = morphologyOf('japanese').sizeM;
  test(
    'lanes and alleys inside larger roads; small plots of detached houses',
    () => {
      for (const seed of [1, 2, 3]) {
        const g = generate({ morphology: 'japanese', seed, styleSeed: 1, sizeM: size });
        const length = (role: string) =>
          g.network.streets
            .filter((s) => s.role === role)
            .reduce((sum, s) => sum + polylineLength(s.nodes.map((k) => g.network.points[k]!)), 0);
        const km2 = (size * size) / 1e6;
        // Suginami: lanes and local roads about 18 km/km², alleys about 12.
        expect(length('lane') / 1000 / km2, `seed ${seed}`).toBeGreaterThan(10);
        expect(length('alley') / 1000 / km2, `seed ${seed}`).toBeGreaterThan(5);
        const plotArea = median(g.plots.map((p) => signedArea(p.ring)));
        expect(plotArea, `seed ${seed}`).toBeGreaterThan(80);
        expect(plotArea, `seed ${seed}`).toBeLessThan(250);
        const houses = g.buildings.filter((b) => b.role === 'house');
        expect(houses.length, `seed ${seed}`).toBeGreaterThan(500);
        for (const b of houses) {
          const levels = Number(tag(b, 'building:levels'));
          expect(levels).toBeGreaterThanOrEqual(2);
          expect(levels).toBeLessThanOrEqual(3);
          expect(b.attached).toBe(false);
        }
        // TASK-568: a shrine and a temple hall (or a second shrine where the hall does not fit).
        const sacred = g.buildings.filter((b) => b.role === 'shrine' || b.role === 'church');
        expect(sacred.length, `seed ${seed}`).toBeGreaterThanOrEqual(1);
        expect(sacred.length, `seed ${seed}`).toBeLessThanOrEqual(2);
      }
    },
    limit(60_000),
  );

  test('houses keep half a metre from the side lines (Civil Code art. 234): a metre apart', () => {
    const g = generate({ morphology: 'japanese', seed: 4, styleSeed: 1, sizeM: size });
    const houses = g.buildings.filter((b) => b.role === 'house');
    for (let i = 0; i < houses.length; i++)
      for (let j = i + 1; j < houses.length; j++) {
        const a = houses[i]!,
          b = houses[j]!;
        if (dist(a.ring[0]!, b.ring[0]!) > 40) continue;
        expect(ringDistance(a.ring, b.ring)).toBeGreaterThanOrEqual(1 - 1e-6);
      }
  });
});

// TASK-568: a yard the plots reach into is none (back lines that cross in a block narrower than two
// depths): Japanese at 500 m, seed 2 (25 m²), and Haussmann at 1,000 m, seed 3 (27 m²), found by
// TASK-565.
test.each([
  ['japanese', 500, 2],
  ['haussmann', 1000, 3],
] as const)("%s at %i m, seed %i: each block's yard keeps off its plots", (id, sizeM, seed) => {
  const m = morphologyOf(id);
  const params = paramsOf(m, undefined);
  const root = createRandom(seed);
  const ctx = {
    options: { morphology: id, seed, styleSeed: 1, sizeM },
    params,
    sizeM,
    random: (stage: string) => root.derive(stage),
  };
  const network = m.build!.streets(ctx);
  const blocks = blocksOf(network, 400, params.chamfer ?? 0);
  const zoning = m.build!.zone(ctx, blocks, network);
  for (const [i, block] of blocks.entries()) {
    block.use = zoning[i]!.use;
    const { plots, yard } = subdivide(block, zoning[i]!.subdivision, root.derive(`plots:${i}`));
    if (yard)
      for (const p of plots) expect(overlapArea(yard, p.ring), `block ${i}`).toBeLessThan(0.05);
  }
});
