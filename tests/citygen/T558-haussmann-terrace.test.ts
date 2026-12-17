import { describe, expect, test } from 'vitest';
import { generate } from '../../src/citygen/morphology/generate';
import {
  contains,
  dot,
  isConvex,
  isSimple,
  left,
  minWidth,
  overlapArea,
  pointSegment,
  segmentDistance,
  signedArea,
  sub,
  unit,
} from '../../src/citygen/morphology/geometry';
import { ROLES } from '../../src/citygen/morphology/network';
import { MIN_PLOT_WIDTH_M } from '../../src/citygen/morphology/parcels';
import { MIN_BUILDING_WIDTH_M } from '../../src/citygen/morphology/footprints';
import type { Generated, Params } from '../../src/citygen/morphology/types';
import { limit } from '../timeouts';

// TASK-558: Paris Haussmann and UK row houses. Beside phase 1's sweep (T556, every built
// morphology at 400 m), each runs here at its own size over more seeds and at the ends of its
// parameters with the same invariants, and keeps the rules that make it what it is: boulevards
// from a star cutting the fabric into wedges, mid-rise perimeter blocks, mansards, light
// courts; terraces of narrow plots, two storeys, outriggers and yards, alleys, corner shops.

const TOLERANCE_M2 = 0.05;

function problems(g: Generated): string[] {
  const out: string[] = [];
  const lots = new Map(g.blocks.map((b) => [b.id, b.lot]));
  const plots = new Map(g.plots.map((p) => [p.id, p]));
  for (const p of g.plots) {
    if (!isSimple(p.ring) || signedArea(p.ring) <= 0) out.push(`plot ${p.id} not simple`);
    const lot = lots.get(p.block);
    if (!lot || !contains(lot, p.ring, TOLERANCE_M2)) out.push(`plot ${p.id} outside its lot`);
    if (minWidth(p.ring) < MIN_PLOT_WIDTH_M - 0.01) out.push(`plot ${p.id} a sliver`);
  }
  for (let i = 0; i < g.plots.length; i++)
    for (let j = i + 1; j < g.plots.length; j++)
      if (overlapArea(g.plots[i]!.ring, g.plots[j]!.ring) > TOLERANCE_M2)
        out.push(`plots ${g.plots[i]!.id} and ${g.plots[j]!.id} overlap`);
  const segments = g.network.streets.flatMap((s) =>
    s.nodes.slice(1).map((b, k) => ({
      a: g.network.points[s.nodes[k]!]!,
      b: g.network.points[b]!,
      clearance: ROLES[s.role].clearance,
    })),
  );
  for (let i = 0; i < g.buildings.length; i++) {
    const b = g.buildings[i]!;
    if (!isSimple(b.ring) || signedArea(b.ring) <= 0) out.push(`building ${b.id} not simple`);
    const plot = plots.get(b.plot);
    if (!plot || !contains(plot.ring, b.ring, TOLERANCE_M2))
      out.push(`building ${b.id} outside its plot`);
    if (minWidth(b.ring) < MIN_BUILDING_WIDTH_M - 0.01) out.push(`building ${b.id} too narrow`);
    for (let j = i + 1; j < g.buildings.length; j++)
      if (overlapArea(b.ring, g.buildings[j]!.ring) > TOLERANCE_M2)
        out.push(`buildings ${b.id} and ${g.buildings[j]!.id} overlap`);
    for (const s of segments)
      if (
        b.ring.some(
          (p, e) =>
            segmentDistance(s.a, s.b, p, b.ring[(e + 1) % b.ring.length]!) < s.clearance - 0.5,
        )
      ) {
        out.push(`building ${b.id} on a street`);
        break;
      }
  }
  // Streets meet only at their shared points.
  const edges = g.network.streets.flatMap((s) =>
    s.nodes.slice(1).map((b, k): [number, number] => [s.nodes[k]!, b]),
  );
  for (let i = 0; i < edges.length; i++)
    for (let j = i + 1; j < edges.length; j++) {
      const [a, b] = edges[i]!,
        [c, d] = edges[j]!;
      if (a === c || a === d || b === c || b === d) continue;
      const p = g.network.points;
      if (segmentDistance(p[a]!, p[b]!, p[c]!, p[d]!) < 0.01)
        out.push(`streets cross at ${a}-${b}`);
    }
  return out;
}

const tag = (b: Generated['buildings'][number], key: string) => new Map(b.tags).get(key);

describe('Paris Haussmann', () => {
  const run = (seed: number, params?: Params, sizeM = 600) =>
    generate({ morphology: 'haussmann', seed, styleSeed: 1, sizeM, params });

  test(
    'clean geometry over seeds, sizes and the ends of its parameters',
    () => {
      const cases: [number, Params | undefined, number][] = [
        ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((s): [number, undefined, number] => [
          s,
          undefined,
          600,
        ]),
        [1, { arms: 3, irregularity: 0, crossBoulevard: 0 }, 600],
        [2, { arms: 8, irregularity: 1, placeRadius: 90 }, 600],
        [3, { blockLength: 80, blockDepth: 45, cutCorners: 0, boulevardWidth: 24 }, 600],
        [
          4,
          { blockLength: 300, blockDepth: 120, cutCorners: 8, boulevardWidth: 40, plotDepth: 40 },
          600,
        ],
        [5, undefined, 300],
        [6, undefined, 1200],
      ];
      for (const [seed, params, size] of cases) {
        const g = run(seed, params, size);
        expect(g.buildings.length, `seed ${seed}`).toBeGreaterThan(size >= 600 ? 200 : 30);
        expect(problems(g), `seed ${seed} ${JSON.stringify(params)}`).toEqual([]);
      }
    },
    limit(240_000),
  );

  test('boulevards radiate from a star round a place and cut the fabric into wedges', () => {
    for (const seed of [1, 2, 3]) {
      const g = run(seed);
      const arterials = g.network.streets.filter((s) => s.role === 'arterial');
      // Six arms and a crossing boulevard run on past the area's edge.
      expect(arterials.filter((s) => s.stub).length).toBeGreaterThanOrEqual(6);
      // The place: a square block whose streets are all the ring.
      const place = g.blocks.find((b) => b.use === 'square' && b.lot && b.face.length >= 8);
      expect(place, `seed ${seed}`).toBeTruthy();
      // Wedges: blocks with a corner sharper than 60 degrees.
      const wedges = g.blocks.filter((b) => {
        if (b.use !== 'perimeter') return false;
        const f = b.face;
        return f.some((p, i) => {
          const a = unit(sub(f[(i + f.length - 1) % f.length]!, p)),
            c = unit(sub(f[(i + 1) % f.length]!, p));
          return dot(a, c) > 0.5;
        });
      });
      expect(wedges.length, `seed ${seed}`).toBeGreaterThanOrEqual(3);
      // Boulevard trees only: every tree stands in a boulevard's sidewalk.
      const trees = g.greenery.filter((x) => x.form === 'street-trees').flatMap((x) => x.points!);
      expect(trees.length).toBeGreaterThan(50);
      const boulevard = arterials.flatMap((s) =>
        s.nodes.slice(1).map((b, k) => [g.network.points[s.nodes[k]!]!, g.network.points[b]!]),
      );
      for (const t of trees)
        expect(Math.min(...boulevard.map(([a, b]) => pointSegment(t, a!, b!)))).toBeLessThan(15);
    }
  });

  test('mansards or flat roofs, four to seven storeys, light courts, shops on the boulevards', () => {
    const g = run(2);
    const plots = new Map(g.plots.map((p) => [p.id, p]));
    for (const b of g.buildings) {
      expect(tag(b, 'roof:shape')).toMatch(/^(mansard|flat)$/);
      expect(tag(b, 'building')).toBe('apartments');
      expect(tag(b, 'building:levels')).toMatch(b.role === 'shop' ? /^[5-7]$/ : /^[4-7]$/);
      const plot = plots.get(b.plot)!;
      if (plot.kind !== 'whole') expect(b.role === 'shop').toBe(plot.frontRole === 'arterial');
    }
    // Most middle plots carry a U or an L round a light court.
    const middle = g.buildings.filter((b) => plots.get(b.plot)!.kind === 'middle');
    const courts = middle.filter((b) => !isConvex(b.ring));
    expect(courts.length / middle.length).toBeGreaterThan(0.6);
    // Pans coupés: some corner plots front a cut corner.
    expect(g.blocks.some((b) => b.chamfer.some(Boolean))).toBe(true);
  });

  test('boulevards are their width from front to front', () => {
    const g = run(3, { boulevardWidth: 32 });
    const boulevard = g.network.streets
      .filter((s) => s.role === 'arterial')
      .flatMap((s) =>
        s.nodes.slice(1).map((b, k) => [g.network.points[s.nodes[k]!]!, g.network.points[b]!]),
      );
    let near = 0;
    for (const b of g.buildings)
      for (const [a, c] of boulevard)
        if (
          b.ring.some((p, e) => segmentDistance(a!, c!, p, b.ring[(e + 1) % b.ring.length]!) < 15.5)
        )
          near++;
    // The arterial's own clearance (12 m) is the floor; the boulevard's 16 m holds nearly
    // everywhere (a lot the wider line cannot fit keeps the narrower one).
    expect(near / g.buildings.length).toBeLessThan(0.03);
  });
});

describe('UK row houses', () => {
  const run = (seed: number, params?: Params, sizeM = 600) =>
    generate({ morphology: 'uk-terrace', seed, styleSeed: 1, sizeM, params });

  test(
    'clean geometry over seeds, sizes and the ends of its parameters',
    () => {
      const cases: [number, Params | undefined, number][] = [
        ...[1, 2, 3, 4, 5, 6].map((s): [number, undefined, number] => [s, undefined, 600]),
        [1, { alleys: 0, highRoad: 0, gardenShare: 1, gardenDepth: 4 }, 600],
        [2, { plotDepth: 14, houseDepth: 11, outriggerDepth: 10 }, 600],
        [3, { plotDepth: 32, frontageMin: 8, frontageMax: 9, outriggerWidth: 4.5 }, 600],
        [4, { terraceLength: 50, frontageMin: 4, frontageMax: 4 }, 600],
        [5, { terraceLength: 220, outriggerDepth: 0 }, 300],
        [6, undefined, 1200],
      ];
      for (const [seed, params, size] of cases) {
        const g = run(seed, params, size);
        expect(g.buildings.length, `seed ${seed}`).toBeGreaterThan(100);
        expect(problems(g), `seed ${seed} ${JSON.stringify(params)}`).toEqual([]);
      }
    },
    limit(240_000),
  );

  test('narrow plots, two storeys, an outrigger and a by-law yard behind each house', () => {
    const g = run(1);
    const plots = new Map(g.plots.map((p) => [p.id, p]));
    const houses = g.buildings.filter((b) => b.role === 'townhouse');
    expect(houses.length).toBeGreaterThan(1000);
    for (const b of g.buildings) {
      expect(tag(b, 'building:levels')).toMatch(b.role === 'works' ? /^[123]$/ : /^[23]$/);
      const plot = plots.get(b.plot)!;
      if (plot.kind !== 'middle') continue;
      // Drawn between 4.6 and 5.4 m; the last of a row takes what is left, under two.
      expect(plot.frontage).toBeGreaterThanOrEqual(4.6 - 1e-6);
      expect(plot.frontage).toBeLessThan(2 * 4.6);
      // The yard: at least 3 m (10 ft) between the house's back and the plot's.
      const [f0, f1] = plot.front!;
      const n = left(unit(sub(f1!, f0!)));
      const back = Math.max(...b.ring.map((p) => dot(sub(p, f0!), n)));
      // (Measured square to the front: a plot skewed in a wedge gives up to half a metre.)
      expect(back).toBeLessThanOrEqual(plot.depth - 3 + 0.5);
    }
    // Outriggers: the L of a main body and a back wing.
    // (On plots deep enough for one; a shallow plot at a patch's edge, or a house left without a
    // partner for its paired outrigger, as at a dead end's short rows, takes a plain band.)
    const middle = houses.filter(
      (b) => plots.get(b.plot)!.kind === 'middle' && plots.get(b.plot)!.depth >= 20,
    );
    const ells = middle.filter((b) => b.ring.length === 6 && !isConvex(b.ring));
    expect(ells.length / middle.length).toBeGreaterThan(0.6);
    // Front gardens on some streets, none on others.
    const gardens = houses.filter((b) => b.rules.some((r) => r.startsWith('Front garden')));
    expect(gardens.length).toBeGreaterThan(0);
    expect(gardens.length).toBeLessThan(houses.length);
  });

  test('back alleys between the rows, estates at their own angles, corner shops', () => {
    const withAlleys = run(2);
    expect(withAlleys.network.streets.some((s) => s.role === 'alley')).toBe(true);
    // Many houses front a terrace street; the rest the cross streets and main roads.
    const onTerraces = withAlleys.plots.filter((p) => p.frontRole === 'street').length;
    expect(onTerraces / withAlleys.plots.length).toBeGreaterThan(0.4);
    // The terrace streets run at more than two angles (estates laid out each on its own).
    const angles = new Set(
      withAlleys.network.streets
        .filter((s) => s.role === 'street')
        .map((s) => {
          const a = withAlleys.network.points[s.nodes[0]!]!,
            b = withAlleys.network.points[s.nodes.at(-1)!]!;
          const u = unit(sub(b, a));
          // The direction up to its sense, in tenths of a quarter turn.
          return Math.round((u.x < 0 ? -u.y : u.y) * 10);
        }),
    );
    expect(angles.size).toBeGreaterThan(2);
    const shops = withAlleys.buildings.filter((b) => b.role === 'shop');
    expect(shops.length).toBeGreaterThan(4);
    for (const b of shops) expect(tag(b, 'building')).toMatch(/^(retail|commercial)$/);

    const backToBack = run(2, { alleys: 0 });
    expect(backToBack.network.streets.some((s) => s.role === 'alley')).toBe(false);
  });
});
