import { describe, expect, test } from 'vitest';
import { generate, generatedXml } from '../../src/citygen/morphology/generate';
import {
  contains,
  dist,
  inside,
  isSimple,
  overlapArea,
  pointPolyline,
  signedArea,
  type Point,
} from '../../src/citygen/morphology/geometry';
import { kerbLayout, kerbTags } from '../../src/citygen/morphology/parking-kerb';
import { PARKING_PRESETS } from '../../src/citygen/morphology/parking-presets';
import { builtMorphologies } from '../../src/citygen/morphology/registry';
import type { Generated, MorphologyId, ParkingForm } from '../../src/citygen/morphology/types';
import { limit } from '../timeouts';
import { withParking } from './parking-fixture';

// TASK-560: the parking generator's invariants over many seeds: every car park simple, inside its
// plot, apart from buildings and from every other car park; bays inside their car park; aisles in
// their lot; every drive leaving from a point of its street; a building's entrance on its outline;
// a pad or coin lot without a drive beside a street; the same plan twice.

const TOL = 0.05;
const SEEDS = [1, 2, 3, 4, 5, 6];

/** A convex `poly` (a bay) in a ring that may be concave (a lot cut in at its tree islands): its
 * corners and middle inside or on the ring, no corner of the ring inside it. */
function within(ring: Point[], poly: Point[]): boolean {
  const on = (q: Point) => inside(q, ring) || pointPolyline(q, [...ring, ring[0]!]) < 0.01;
  const mid = poly.reduce((s, q) => ({ x: s.x + q.x / poly.length, y: s.y + q.y / poly.length }), {
    x: 0,
    y: 0,
  });
  const shrunk = poly.map((q) => ({
    x: q.x + (mid.x - q.x) * 0.02,
    y: q.y + (mid.y - q.y) * 0.02,
  }));
  return poly.every(on) && on(mid) && !ring.some((q) => inside(q, shrunk));
}

function problems(g: Generated): string[] {
  const out: string[] = [];
  const plots = new Map(g.plots.map((p) => [p.id, p]));
  const offStreet = g.parking.filter((p) => p.form !== 'on-street');
  const grounds = offStreet.filter((p) => p.form !== 'underground');
  for (const [i, p] of offStreet.entries()) {
    const name = `${p.form} ${i} on plot ${p.plot}`;
    if (!isSimple(p.ring) || signedArea(p.ring) <= 0) out.push(`${name}: not a simple ring`);
    const plot = plots.get(p.plot);
    if (!plot || !contains(plot.ring, p.ring, TOL)) out.push(`${name}: outside its plot`);
    for (const s of p.structures ?? [])
      if (!contains(p.ring, s.ring, TOL)) out.push(`${name}: a building outside it`);
    for (const bay of p.bays ?? [])
      if (!within(p.ring, bay)) {
        out.push(`${name}: a bay outside it`);
        break;
      }
    for (const aisle of p.aisles ?? [])
      for (const q of aisle)
        if (!inside(q, p.ring) && pointPolyline(q, [...p.ring, p.ring[0]!]) > 0.01)
          out.push(`${name}: an aisle leaves it`);
    if (p.drive) {
      const street = g.network.streets[p.drive.street]!;
      if (!street.nodes.includes(p.drive.mouth))
        out.push(`${name}: its mouth is not on its street`);
      if (dist(g.network.points[p.drive.mouth]!, p.drive.line[0]!) > 1e-6)
        out.push(`${name}: its drive does not start at its mouth`);
    } else if (p.form !== 'underground') {
      const near = g.network.streets.some((s) =>
        p.ring.some(
          (q) =>
            pointPolyline(
              q,
              s.nodes.map((k) => g.network.points[k]!),
            ) <= 25,
        ),
      );
      if (!near) out.push(`${name}: no street within 25 m`);
    }
    if (p.entrance && pointPolyline(p.entrance, [...p.ring, p.ring[0]!]) > 1)
      out.push(`${name}: its entrance is off its outline`);
    // Clear of every building (a basement lies under its own; a pad touches its garage).
    if (p.form !== 'underground')
      for (const b of g.buildings)
        for (const r of [p.ring, ...(p.structures ?? []).map((s) => s.ring)])
          if (overlapArea(r, b.ring) > TOL) out.push(`${name}: overlaps building ${b.id}`);
  }
  for (let i = 0; i < grounds.length; i++)
    for (let j = i + 1; j < grounds.length; j++)
      if (overlapArea(grounds[i]!.ring, grounds[j]!.ring) > TOL)
        out.push(
          `${grounds[i]!.form} and ${grounds[j]!.form} on plots ${grounds[i]!.plot}, ${grounds[j]!.plot} overlap`,
        );
  return out;
}

/** Every form, on a grid with a quarter of its blocks given over to sites. */
const ALL_SITES: [MorphologyId, ParkingForm[], number][] = [
  ['grid', ['underground', 'surface-lot', 'garage', 'multistorey', 'coin', 'on-street'], 4],
  ['sprawl', ['surface-lot', 'driveway', 'on-street'], 0],
  // Medieval streets and lanes have no room at the kerb (`kerbLayout`).
  ['medieval', ['garage', 'coin', 'surface-lot'], 3],
];

describe.each(builtMorphologies().map((m) => m.id))('%s with its preset', (id) => {
  test(
    'clean parking over many seeds, and the same plan twice',
    () => {
      for (const seed of SEEDS) {
        const g = generate({ morphology: id, seed, styleSeed: 1, sizeM: 500 });
        expect(problems(g), `seed ${seed}`).toEqual([]);
      }
      const options = { morphology: id, seed: 7, styleSeed: 1, sizeM: 500 };
      expect(generatedXml(generate(options))).toBe(generatedXml(generate(options)));
    },
    limit(120_000),
  );
});

describe.each(ALL_SITES)('%s with sites', (id, forms, every) => {
  test(
    'every form placed cleanly over many seeds',
    () => {
      const restore = withParking(
        id,
        forms,
        {
          ...PARKING_PRESETS[id].parkingRules,
          sites: { 'surface-lot': 1, garage: 1, multistorey: 1, coin: 1 },
          underground: 0.5,
          driveways: 0.5,
          treeEvery: 6,
          onStreet: { collector: 'angled', arterial: 'parallel', local: 'parallel' },
        },
        every,
      );
      try {
        const seen = new Set<string>();
        for (const seed of SEEDS) {
          const g = generate({ morphology: id, seed, styleSeed: 1, sizeM: 600 });
          for (const p of g.parking) seen.add(p.form);
          expect(problems(g), `seed ${seed}`).toEqual([]);
        }
        for (const form of forms)
          if (form !== 'underground' || id === 'grid') expect(seen).toContain(form);
      } finally {
        restore();
      }
    },
    limit(240_000),
  );
});

test('a kerb layout steps down to what its role has room for', () => {
  expect(kerbLayout('collector', { onStreet: { collector: 'perpendicular' } })).toBe('angled');
  expect(kerbLayout('local', { onStreet: { local: 'angled' } })).toBe('parallel');
  expect(kerbLayout('street', { onStreet: { street: 'parallel' } })).toBe('none');
  expect(kerbLayout('local', {})).toBeUndefined();
  expect(kerbTags('collector', { onStreet: { collector: 'angled' } })).toEqual([
    ['parking:both', 'lane'],
    ['parking:both:orientation', 'diagonal'],
  ]);
  expect(kerbTags('lane', { onStreet: { lane: 'none' } })).toEqual([['parking:both', 'no']]);
});
