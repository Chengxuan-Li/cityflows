import { describe, expect, test } from 'vitest';
import {
  generate,
  generatedXml,
  morphologyOf,
  paramsOf,
} from '../../src/citygen/morphology/generate';
import {
  contains,
  isSimple,
  minWidth,
  overlapArea,
  segmentDistance,
  signedArea,
} from '../../src/citygen/morphology/geometry';
import { ROLES } from '../../src/citygen/morphology/network';
import { MIN_PLOT_WIDTH_M } from '../../src/citygen/morphology/parcels';
import { MIN_BUILDING_WIDTH_M } from '../../src/citygen/morphology/footprints';
import { builtMorphologies, morphologies } from '../../src/citygen/morphology/registry';
import type { Generated, MorphologyId } from '../../src/citygen/morphology/types';
import { limit } from '../timeouts';

// TASK-556: the generation lab's library. Every built morphology, over many seeds, keeps its
// geometry clean: plots simple, inside their block's lot line and apart; footprints simple,
// inside their plot, apart, no narrower than a room and clear of every street by its role's
// clearance; the same options give the same plan; a style reroll keeps every ring.

const BUILT = builtMorphologies().map((m) => m.id);
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
/** Small towns for the seed sweep, so the suite stays quick; one full size each below. */
const SWEEP_SIZE_M = 400;
const TOLERANCE_M2 = 0.05;

function problems(g: Generated): string[] {
  const out: string[] = [];
  const lots = new Map(g.blocks.map((b) => [b.id, b.lot]));
  const plots = new Map(g.plots.map((p) => [p.id, p]));
  for (const p of g.plots) {
    if (!isSimple(p.ring) || signedArea(p.ring) <= 0) out.push(`plot ${p.id} not a simple ring`);
    const lot = lots.get(p.block);
    if (!lot || !contains(lot, p.ring, TOLERANCE_M2)) out.push(`plot ${p.id} outside its lot`);
    if (minWidth(p.ring) < MIN_PLOT_WIDTH_M - 0.01) out.push(`plot ${p.id} narrower than a plot`);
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
      role: s.role,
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
      for (let e = 0; e < b.ring.length; e++)
        if (
          segmentDistance(s.a, s.b, b.ring[e]!, b.ring[(e + 1) % b.ring.length]!) <
          s.clearance - 0.5
        ) {
          out.push(`building ${b.id} within the clearance of a ${s.role}`);
          break;
        }
  }
  return out;
}

test("the registry lists all nine morphologies, phase 1's three among those built", () => {
  expect(morphologies.map((m) => m.id)).toEqual([
    'medieval',
    'grid',
    'superblock',
    'haussmann',
    'uk-terrace',
    'uk-postwar',
    'sprawl',
    'gated',
    'japanese',
  ]);
  // TASK-559 and its sibling packages add theirs; the list only grows.
  expect(BUILT).toEqual(expect.arrayContaining(['grid', 'medieval', 'sprawl']));
  for (const m of morphologies) {
    expect(m.reference.plotM, m.id).toBeTruthy();
    for (const spec of m.params) {
      const value = m.defaults[spec.key];
      expect(value, `${m.id}.${spec.key}`).toBeGreaterThanOrEqual(spec.min);
      expect(value, `${m.id}.${spec.key}`).toBeLessThanOrEqual(spec.max);
    }
  }
});

describe.each(BUILT)('%s', (id: MorphologyId) => {
  test(
    'clean geometry over many seeds',
    () => {
      for (const seed of SEEDS) {
        const g = generate({ morphology: id, seed, styleSeed: 1, sizeM: SWEEP_SIZE_M });
        expect(g.buildings.length, `seed ${seed}`).toBeGreaterThan(20);
        expect(problems(g), `seed ${seed}`).toEqual([]);
      }
    },
    limit(60_000),
  );

  test(
    'clean geometry at its own size, and the same plan twice',
    () => {
      const options = { morphology: id, seed: 11, styleSeed: 3, sizeM: morphologyOf(id).sizeM };
      const g = generate(options);
      expect(problems(g)).toEqual([]);
      expect(generatedXml(generate(options))).toBe(generatedXml(g));
    },
    limit(60_000),
  );

  test('a style reroll keeps every ring and changes some tags', () => {
    const options = { morphology: id, seed: 5, styleSeed: 1, sizeM: SWEEP_SIZE_M };
    const a = generate(options);
    const b = generate({ ...options, styleSeed: 2 });
    expect(b.plots.map((p) => p.ring)).toEqual(a.plots.map((p) => p.ring));
    expect(b.buildings.map((x) => x.ring)).toEqual(a.buildings.map((x) => x.ring));
    expect(b.buildings.map((x) => x.tags)).not.toEqual(a.buildings.map((x) => x.tags));
  });

  test('style weights steer the tags', () => {
    const m = morphologyOf(id);
    const role = Object.keys(m.styles)[0] as keyof typeof m.styles;
    // The lab's weights replace the table's value by value: all others to 0, flat to 1.
    const zero = Object.fromEntries(
      Object.keys(m.styles[role]!.tags['roof:shape']).map((v) => [v, 0]),
    );
    const g = generate({
      morphology: id,
      seed: 2,
      styleSeed: 1,
      sizeM: SWEEP_SIZE_M,
      styleWeights: { [role]: { 'roof:shape': { ...zero, flat: 1 } } },
    });
    const ofRole = g.buildings.filter((b) => b.role === role);
    expect(ofRole.length).toBeGreaterThan(0);
    for (const b of ofRole) expect(new Map(b.tags).get('roof:shape')).toBe('flat');
  });

  test('parameters out of range are clamped', () => {
    const m = morphologyOf(id);
    const params = paramsOf(m, Object.fromEntries(m.params.map((s) => [s.key, s.max * 10 + 100])));
    for (const s of m.params) expect(params[s.key]).toBeLessThanOrEqual(s.max);
  });
});
