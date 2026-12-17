import { describe, expect, test } from 'vitest';
import { generate, generatedXml, morphologyOf } from '../../src/citygen/morphology/generate';
import {
  boxOf,
  contains,
  isSimple,
  minWidth,
  overlapArea,
  pointSegment,
  segmentDistance,
  signedArea,
  type Point,
} from '../../src/citygen/morphology/geometry';
import { ROLES } from '../../src/citygen/morphology/network';
import { MIN_PLOT_WIDTH_M } from '../../src/citygen/morphology/parcels';
import { MIN_BUILDING_WIDTH_M } from '../../src/citygen/morphology/footprints';
import type { Generated, MorphologyId, Params } from '../../src/citygen/morphology/types';
import { importOsm } from '../../src/importers/osm';
import { limit } from '../timeouts';

// TASK-557: the superblock (the Barcelona superilla and the microdistrict) and the Asian gated
// estate (the xiaoqu, the Singapore condominium, the HDB-like estate), each preset over many
// seeds: plots and footprints clean as TASK-556 asks, and each morphology's own rules held: the
// superilla's facades on the 20 m street's building line and its inner streets calmed; slabs
// facing south, rows the sun spacing apart and ends the fire spacing apart; gates with guard
// houses; and every plan imports with all its buildings.

const SEEDS = [1, 2, 3, 4, 5, 6];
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
  for (const [i, b] of g.buildings.entries()) {
    if (!isSimple(b.ring) || signedArea(b.ring) <= 0) out.push(`building ${b.id} not simple`);
    const plot = plots.get(b.plot);
    if (!plot || !contains(plot.ring, b.ring, TOLERANCE_M2))
      out.push(`building ${b.id} outside its plot`);
    if (minWidth(b.ring) < MIN_BUILDING_WIDTH_M - 0.01) out.push(`building ${b.id} too narrow`);
    for (const other of g.buildings.slice(i + 1))
      if (overlapArea(b.ring, other.ring) > TOLERANCE_M2)
        out.push(`buildings ${b.id} and ${other.id} overlap`);
    for (const s of segments)
      if (b.ring.some((p, e) => segmentDistance(s.a, s.b, p, b.ring[(e + 1) % b.ring.length]!) < s.clearance - 0.5)) {
        out.push(`building ${b.id} within a street's clearance`);
        break;
      }
  }
  return out;
}

const run = (morphology: MorphologyId, seed: number, params: Params = {}, sizeM?: number) =>
  generate({
    morphology,
    seed,
    styleSeed: 1,
    sizeM: sizeM ?? morphologyOf(morphology).sizeM,
    params,
  });

const CASES: [MorphologyId, string][] = [
  ['superblock', 'Superilla (Barcelona)'],
  ['superblock', 'Eixample, not calmed'],
  ['superblock', 'Microdistrict (Soviet)'],
  ['superblock', 'Work-unit superblock (China)'],
  ['gated', 'Chinese xiaoqu'],
  ['gated', 'Xiaoqu in rows'],
  ['gated', 'Singapore condominium'],
  ['gated', 'HDB-like estate'],
];

describe.each(CASES)('%s: %s', (id, preset) => {
  const params = morphologyOf(id).presets![preset]!;
  test(
    'clean geometry over many seeds and sizes, the same plan twice',
    () => {
      for (const seed of SEEDS) {
        const sizeM = [400, 600, morphologyOf(id).sizeM][seed % 3]!;
        const g = run(id, seed, params, sizeM);
        expect(g.buildings.length, `seed ${seed}`).toBeGreaterThan(5);
        expect(problems(g), `seed ${seed} at ${sizeM} m`).toEqual([]);
      }
      expect(generatedXml(run(id, 9, params))).toBe(generatedXml(run(id, 9, params)));
    },
    limit(120_000),
  );

  test(
    'imports with every building, on the right',
    () => {
      const g = run(id, 3, params);
      const result = importOsm(generatedXml(g), {
        importerVersion: '1',
        context: true,
        terrain: false,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const buildings = (result.city.context?.features ?? []).filter(
        (f) => f.kind === 'area' && f.class === 'building',
      );
      expect(buildings.length).toBe(g.buildings.length);
      expect(result.city.drivingSide).toBe('right');
    },
    limit(60_000),
  );
});

/** The nearest street centreline to a point, and its role. */
function nearestStreet(g: Generated, p: Point) {
  let best = { d: Infinity, role: '' };
  for (const s of g.network.streets)
    for (let k = 1; k < s.nodes.length; k++) {
      const d = pointSegment(p, g.network.points[s.nodes[k - 1]!]!, g.network.points[s.nodes[k]!]!);
      if (d < best.d) best = { d, role: s.role };
    }
  return best;
}

describe('the superilla', () => {
  test('inner streets are living streets, the ring keeps the traffic', () => {
    const g = run('superblock', 1);
    const roles = new Set(g.network.streets.map((s) => s.role));
    expect([...roles].toSorted()).toEqual(['collector', 'lane']);
    // 800 m: two superillas each way; each calmed street runs on through the next superilla.
    const calmed = g.network.streets.filter((s) => s.role === 'lane');
    expect(calmed.length).toBe(8);
    const xml = generatedXml(g);
    expect(xml).toContain('<tag k="highway" v="living_street"/>');
  });

  test('every facade stands on the building line of a 20 m street', () => {
    const g = run('superblock', 2, {}, 400);
    // Each apartment house's street side: its nearest corner to a street, 10.5 m from the
    // centreline whether the street is calmed or not.
    const fronts = g.buildings.map((b) => Math.min(...b.ring.map((p) => nearestStreet(g, p).d)));
    expect(fronts.length).toBeGreaterThan(50);
    for (const d of fronts) expect(d).toBeGreaterThan(10.5 - 0.05);
    const onLine = fronts.filter((d) => d < 10.5 + 0.05);
    expect(onLine.length).toBe(fronts.length);
  });

  test('corners are chamfered and each block keeps a courtyard', () => {
    const g = run('superblock', 3, {}, 400);
    expect(g.buildings.some((b) => b.rules.some((r) => r.includes('chamfer')))).toBe(true);
    const courtyards = g.greenery.filter((x) => x.form === 'courtyard');
    expect(courtyards.length).toBe(9);
  });
});

/** Pairs of residential buildings one north of the other (overlapping east-west), and their gap. */
function northSouthGaps(rings: Point[][]): number[] {
  const gaps: number[] = [];
  const boxes = rings.map(boxOf);
  for (let i = 0; i < boxes.length; i++)
    for (let j = 0; j < boxes.length; j++) {
      const a = boxes[i]!,
        b = boxes[j]!;
      if (i === j || a.maxX <= b.minX + 0.01 || b.maxX <= a.minX + 0.01) continue;
      if (b.minY >= a.maxY - 0.01) gaps.push(b.minY - a.maxY);
    }
  return gaps;
}

function eastWestGaps(rings: Point[][]): number[] {
  const gaps: number[] = [];
  const boxes = rings.map(boxOf);
  for (let i = 0; i < boxes.length; i++)
    for (let j = 0; j < boxes.length; j++) {
      const a = boxes[i]!,
        b = boxes[j]!;
      if (i === j || a.maxY <= b.minY + 0.01 || b.maxY <= a.minY + 0.01) continue;
      if (b.minX >= a.maxX - 0.01) gaps.push(b.minX - a.maxX);
    }
  return gaps;
}

describe('slabs, rows and spacings', () => {
  test.each([1, 2, 3, 4])('the microdistrict, seed %i: rows the sun spacing apart', (seed) => {
    const g = run('superblock', seed, { variant: 1 });
    const slabs = g.buildings.filter((b) => b.role === 'slab').map((b) => b.ring);
    expect(slabs.length).toBeGreaterThan(20);
    expect(g.buildings.filter((b) => b.role === 'school').length).toBe(4);
    // 1.5 × nine storeys of 3 m; ends 15 m apart.
    for (const d of northSouthGaps(slabs)) expect(d).toBeGreaterThan(15 - 0.01);
    const inner = g.buildings.filter((b) => b.role === 'slab' && b.rules[0]!.includes('south'));
    for (const d of northSouthGaps(inner.map((b) => b.ring))) expect(d).toBeGreaterThan(40.5 - 0.01);
    for (const b of inner) {
      const box = boxOf(b.ring);
      expect(box.maxX - box.minX).toBeGreaterThan(box.maxY - box.minY);
    }
  });

  test.each([1, 2, 3, 4, 5])('the xiaoqu, seed %i: slabs face south, the spacings held', (seed) => {
    for (const enclosed of [1, 0]) {
      const g = run('gated', seed, { enclosed });
      const homes = g.buildings.filter((b) => b.role === 'apartments').map((b) => b.ring);
      expect(homes.length).toBeGreaterThan(20);
      for (const ring of homes) {
        const box = boxOf(ring);
        expect(box.maxX - box.minX).toBeGreaterThan(box.maxY - box.minY);
      }
      // Sun: 1.0 × 18 storeys × 3 m north to south; fire: 13 m east to west.
      for (const d of northSouthGaps(homes)) expect(d).toBeGreaterThan(54 - 0.01);
      for (const d of eastWestGaps(homes)) expect(d).toBeGreaterThan(13 - 0.01);
      // Two gates an estate, a guard house at each; a clubhouse at most one an estate.
      const estates = (600 / 280) | 0;
      expect(g.buildings.filter((b) => b.role === 'gatehouse').length).toBe(2 * estates ** 2);
      expect(g.buildings.filter((b) => b.role === 'clubhouse').length).toBeLessThanOrEqual(
        estates ** 2,
      );
    }
  });

  test('the enclosed xiaoqu keeps a garden in each estate', () => {
    const g = run('gated', 1);
    expect(g.greenery.filter((x) => x.form === 'garden').length).toBe(4);
  });

  test('the estate road loops inside the arterials and leaves by two gates', () => {
    const g = run('gated', 4, {}, 400);
    const lanes = g.network.streets.filter((s) => s.role === 'lane');
    expect(lanes.length).toBe(4);
    expect(g.network.streets.filter((s) => s.role === 'arterial').length).toBe(4);
  });

  test('condominium towers stand 30 m apart; the HDB estate has its car park and no gates', () => {
    const condo = run('gated', 2, morphologyOf('gated').presets!['Singapore condominium']);
    const towers = condo.buildings.filter((b) => b.role === 'apartments').map((b) => b.ring);
    expect(towers.length).toBeGreaterThan(8);
    for (const d of [...northSouthGaps(towers), ...eastWestGaps(towers)])
      expect(d).toBeGreaterThan(30 - 0.01);
    const hdb = run('gated', 2, morphologyOf('gated').presets!['HDB-like estate']);
    expect(hdb.buildings.filter((b) => b.role === 'gatehouse')).toEqual([]);
    expect(hdb.buildings.filter((b) => b.role === 'garage').length).toBeGreaterThan(0);
  });
});
