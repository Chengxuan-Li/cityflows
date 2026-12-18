import { areaD, EndType, inflatePathsD, JoinType } from 'clipper2-ts';
import { describe, expect, test } from 'vitest';
import {
  generate,
  generatedXml,
  morphologyOf,
  paramsOf,
} from '../../src/citygen/morphology/generate';
import {
  add,
  dist,
  isSimple,
  overlapArea,
  segmentDistance,
  signedArea,
  sub,
} from '../../src/citygen/morphology/geometry';
import {
  blocksOf,
  clearanceOf,
  faces,
  insertPoint,
  streetTags,
} from '../../src/citygen/morphology/network';
import { subdivide } from '../../src/citygen/morphology/parcels';
import { builtMorphologies } from '../../src/citygen/morphology/registry';
import { createRandom } from '../../src/geo/random';
import { planLonLat, type OriginCountry } from '../../src/citygen/xml';
import { countryMarkingTheme, geographicCountry } from '../../src/importers/country';
import type { BlockUse, Generated } from '../../src/citygen/morphology/types';
import type { City } from '../../src/schema';
import { limit } from '../timeouts';

// TASK-565: the generation pipeline's shared rules. Footways run through blocks without bounding
// them; only a cul-de-sac's end is a turning circle; and no block with room for a house is left
// without plots unless it is meant to be open.

const BUILT = builtMorphologies().map((m) => m.id);
const SEEDS = [1, 2, 3, 4, 5, 6];
/** A house plot: the upper end of the Japanese house plot, the smallest of the morphologies'
 * (100-150 m², TASK-556's table). */
const HOUSE_PLOT_M2 = 150;
/** Blocks meant to be open ground (a yard is the inside of a perimeter block, not a block). */
const OPEN: BlockUse[] = ['park', 'square', 'open'];

/** The ground a face leaves inside its streets' clearances, at the widest clearance of its
 * streets (so never more than its lot could be). */
function room(g: Generated, face: ReturnType<typeof faces>[number]): number {
  const clearance = Math.max(...face.edges.map((e) => clearanceOf(g.network.streets[e.street]!)));
  const inset = inflatePathsD([face.ring], -clearance, JoinType.Miter, EndType.Polygon, 4);
  return inset.reduce((s, path) => s + Math.abs(areaD(path)), 0);
}

describe('blocks with room for a house have plots', () => {
  test.each(BUILT)(
    '%s, seeds 1-6',
    (id) => {
      const empty: string[] = [];
      for (const seed of SEEDS) {
        const g = generate({ morphology: id, seed, styleSeed: 1, sizeM: morphologyOf(id).sizeM });
        const ringsOf = faces(g.network);
        const planted = new Set(g.plots.map((p) => p.block));
        for (const b of g.blocks) {
          if (planted.has(b.id) || OPEN.includes(b.use)) continue;
          const ground = b.lot ? signedArea(b.lot) : room(g, ringsOf[b.id]!);
          if (ground >= HOUSE_PLOT_M2)
            empty.push(
              `seed ${seed} block ${b.id} (${b.use}, ${b.lot ? 'lot' : 'no lot'}, ${Math.round(ground)} m²)`,
            );
        }
      }
      expect(empty).toEqual([]);
    },
    limit(60_000),
  );
});

test('a dead end that stops short of another street keeps its block a lot', () => {
  // A square block of local streets and an alley, with a 4 m lane running in from the south
  // and ending 5 m short of the alley along the north side: its cap (4 m) reaches past the
  // alley's lot line (3.5 m), which used to leave the block no lot.
  const points = [
    { x: 0, y: 0 },
    { x: 80, y: 0 },
    { x: 80, y: 60 },
    { x: 0, y: 60 },
    { x: 40, y: 0 },
    { x: 40, y: 55 },
  ];
  const network = {
    points,
    streets: [
      { role: 'local' as const, nodes: [0, 4, 1, 2], name: '' },
      { role: 'alley' as const, nodes: [2, 3], name: '' },
      { role: 'local' as const, nodes: [3, 0], name: '' },
      { role: 'lane' as const, nodes: [4, 5], name: '' },
    ],
  };
  const [block] = blocksOf(network, 400);
  const lot = block!.lot!;
  expect(lot).not.toBeNull();
  expect(isSimple(lot)).toBe(true);
  // Clear of the alley and of the lane by their clearances, as every lot line is.
  for (const [k, p] of lot.entries()) {
    const q = lot[(k + 1) % lot.length]!;
    expect(segmentDistance(p, q, points[2]!, points[3]!)).toBeGreaterThan(3.5 - 0.5);
    expect(segmentDistance(p, q, points[4]!, points[5]!)).toBeGreaterThan(4 - 0.5);
  }
});

test('a face that passes a junction twice keeps its lot: an 8 m street ending at a 6.5 m one', () => {
  // A street (6.5 m) runs in from the west side and ends inside the block; a local street (8 m)
  // leaves it at a right angle part-way, to the south side. The face passes that junction on
  // both sides of the 6.5 m street.
  const points = [
    { x: 0, y: 0 },
    { x: 120, y: 0 },
    { x: 120, y: 100 },
    { x: 0, y: 100 },
    { x: 0, y: 60 },
    { x: 50, y: 60 },
    { x: 90, y: 60 },
    { x: 50, y: 0 },
  ];
  const network = {
    points,
    streets: [
      { role: 'local' as const, nodes: [0, 7, 1, 2, 3, 4, 0], name: '' },
      { role: 'street' as const, nodes: [4, 5, 6], name: '' },
      { role: 'local' as const, nodes: [5, 7], name: '' },
    ],
  };
  const blocks = blocksOf(network, 400);
  const north = blocks.find((b) => b.face.some((p) => p.y === 100))!;
  expect(north.lot).not.toBeNull();
});

test('a footway runs through a block without dividing it, and is written as a footway', () => {
  const g = generate({ morphology: 'grid', seed: 1, styleSeed: 1, sizeM: 600 });
  const before = blocksOf(g.network, 400).map((b) => [b.lot ? signedArea(b.lot) : 0, b.area]);
  // A path across the largest block, from the middle of one side to the middle of the other.
  const big = g.blocks.reduce((a, b) => (b.area > a.area ? b : a));
  const side = (k: number) => {
    const a = big.face[k]!,
      b = big.face[(k + 1) % big.face.length]!;
    return { at: add(a, sub(b, a), 0.5), len: dist(a, b) };
  };
  const ks = big.face.map((_, k) => k).sort((p, q) => side(q).len - side(p).len);
  const ends = [ks[0]!, ks[1]!].map((k) => {
    const at = side(k).at;
    const street = g.network.streets.findIndex((s) =>
      s.nodes.some((i, j) => {
        const next = s.nodes[j + 1];
        if (next === undefined) return false;
        const a = g.network.points[i]!,
          b = g.network.points[next]!;
        return Math.abs(dist(a, at) + dist(at, b) - dist(a, b)) < 1e-6;
      }),
    );
    return insertPoint(g.network, street, at);
  });
  g.network.streets.push({ role: 'footway', nodes: ends, name: '' });
  const after = blocksOf(g.network, 400).map((b) => [b.lot ? signedArea(b.lot) : 0, b.area]);
  expect(after.length).toBe(before.length);
  for (const [k, [lot, area]] of after.entries()) {
    expect(lot).toBeCloseTo(before[k]![0]!, 6);
    expect(area).toBeCloseTo(before[k]![1]!, 6);
  }
  expect(streetTags('footway', '', 'de')).toEqual([['highway', 'footway']]);
  const xml = generatedXml(g);
  expect(xml.match(/<tag k="highway" v="footway"\/>/g)?.length).toBe(1);
});

test('only a cul-de-sac ends in a turning circle', () => {
  let heads = 0;
  for (const id of BUILT) {
    const g = generate({ morphology: id, seed: 1, styleSeed: 1, sizeM: morphologyOf(id).sizeM });
    const xml = generatedXml(g);
    const count = xml.match(/v="turning_circle"/g)?.length ?? 0;
    const streetsAt = new Map<number, number>();
    for (const s of g.network.streets)
      for (const i of new Set(s.nodes)) streetsAt.set(i, (streetsAt.get(i) ?? 0) + 1);
    const half = g.options.sizeM / 2 + 40;
    const expected = g.network.streets
      .filter((s) => s.role === 'cul-de-sac')
      .flatMap((s) => [s.nodes[0]!, s.nodes.at(-1)!])
      .filter((end) => {
        const p = g.network.points[end]!;
        return streetsAt.get(end) === 1 && Math.abs(p.x) < half && Math.abs(p.y) < half;
      }).length;
    expect(count, id).toBe(expected);
    heads += count;
  }
  // Sprawl's courts and the post-war closes have them.
  expect(heads).toBeGreaterThan(0);
});

test('every origin lies in its own country, the largest plan too; Japan and Singapore drive on the left', () => {
  for (const country of ['de', 'gb', 'us', 'fr', 'jp', 'sg'] as OriginCountry[])
    for (const x of [-640, 640])
      for (const y of [-640, 640]) {
        const origin = planLonLat(country, { x, y });
        expect(geographicCountry({ origin } as City['geo']), country).toBe(country);
      }
  expect(countryMarkingTheme('jp')).toBe('uk');
  expect(countryMarkingTheme('sg')).toBe('uk');
  expect(countryMarkingTheme('fr')).toBeUndefined();
});

// TASK-565: at a capped corner (TASK-564) the yard turns at the corner plot's back, not at the far
// meeting of the two back lines, which reached into the plots beside it (medieval, 1,000 m, seed 2:
// 4.1 m²).
test("a perimeter block's yard keeps off its plots", () => {
  for (const [sizeM, seed] of [
    [1000, 2],
    [800, 3],
    [1200, 1],
  ] as const) {
    const m = morphologyOf('medieval');
    const params = paramsOf(m, undefined);
    const root = createRandom(seed);
    const ctx = {
      options: { morphology: 'medieval' as const, seed, styleSeed: 1, sizeM },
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
      if (!yard) continue;
      for (const p of plots)
        expect(overlapArea(yard, p.ring), `${sizeM} m seed ${seed} block ${i}`).toBeLessThan(0.05);
    }
  }
});
