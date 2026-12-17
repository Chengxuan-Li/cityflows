import { expect, test } from 'vitest';
import { generate, generatedXml } from '../../src/citygen/morphology/generate';
import { centroid, dist } from '../../src/citygen/morphology/geometry';
import { PARKING_PRESETS } from '../../src/citygen/morphology/parking-presets';
import type { MorphologyId, ParkingForm, ParkingRules } from '../../src/citygen/morphology/types';
import { builtMorphologies } from '../../src/citygen/morphology/registry';
import { planLonLat } from '../../src/citygen/xml';
import { importOsm } from '../../src/importers/osm';
import { fingerprintXml } from '../../src/importers/reference/fingerprint';
import manifest from '../../fixtures/reference/manifest.json';
import targets from '../../fixtures/reference/targets.json';
import { compile } from '../../src/network';
import { limit } from '../timeouts';
import { withParking } from './parking-fixture';

// TASK-560: generated parking passes the importer's rules. Every lot is kept and reached, its
// bays all have a path, the importer lays at least nine in ten of the bays laid out (and none
// where none were); every car park building and basement is a garage with a way in, and every
// entrance node is linked; nothing is dropped. And each built morphology's car parks cover a share of
// its ground in its references' range (TASK-562's `parking.areaShare` target).

const OPTIONS = { importerVersion: '1', context: true, terrain: false } as const;
const BAD = [
  'parking_dropped',
  'parking_unreachable',
  'parking_entry_unreachable',
  'parking_area_skipped',
  'lot_stalls_unreachable',
  'osm_parking_entrance_unlinked',
];

const CASES: [string, MorphologyId, ParkingForm[] | null, ParkingRules | null, number][] = [
  ['sprawl preset', 'sprawl', null, null, 0],
  ['grid preset', 'grid', null, null, 0],
  [
    'grid, every form on sites',
    'grid',
    ['underground', 'surface-lot', 'garage', 'multistorey', 'coin', 'on-street'],
    {
      onStreet: { arterial: 'parallel', collector: 'angled' },
      sites: { 'surface-lot': 1, garage: 1, multistorey: 1, coin: 1 },
      underground: 0.5,
      treeEvery: 6,
    },
    4,
  ],
  [
    'medieval, courts and coin lots on sites',
    'medieval',
    ['garage', 'coin', 'surface-lot'],
    { ...PARKING_PRESETS.medieval.parkingRules, sites: { garage: 2, coin: 1, 'surface-lot': 1 } },
    3,
  ],
];

test.each(CASES)(
  '%s: the importer accepts the parking',
  (_name, id, forms, rules, every) => {
    const restore = forms ? withParking(id, forms, rules!, every) : () => {};
    try {
      for (const seed of [1, 2]) {
        const g = generate({ morphology: id, seed, styleSeed: 1, sizeM: 600 });
        const result = importOsm(generatedXml(g), OPTIONS);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const compiled = compile(result.city);
        expect(compiled.ok).toBe(true);
        if (!compiled.ok) return;
        const diagnostics = [...result.diagnostics, ...compiled.diagnostics];
        expect(diagnostics.filter((d) => BAD.includes(d.code)).map((d) => d.message)).toEqual([]);
        const facilities = Object.values(result.city.parking ?? {});
        // Lots: each generated lot is one imported lot, and the importer lays its bays.
        const lots = g.parking.filter(
          (p) => (p.form === 'surface-lot' || p.form === 'coin') && p.tags,
        );
        const imported = facilities.filter((f) => f.kind === 'lot');
        expect(imported.length).toBe(lots.length);
        let designed = 0,
          laid = 0;
        for (const lot of lots) {
          const c = centroid(lot.ring);
          const match = imported.find(
            (f) =>
              f.shape?.kind === 'polygon' &&
              // The importer's y runs south.
              dist(centroid(f.shape.ring), { x: c.x, y: -c.y }) < 1,
          );
          expect(match, `seed ${seed}: lot at ${c.x.toFixed(0)}, ${c.y.toFixed(0)}`).toBeDefined();
          const stalls = compiled.compiled.lots?.find((l) => l.id === match!.id)?.stallCount ?? 0;
          designed += lot.bays!.length;
          laid += stalls;
          expect(stalls, `seed ${seed}: bays of a lot`).toBeGreaterThanOrEqual(
            Math.floor(lot.bays!.length * 0.85),
          );
        }
        if (designed) expect(laid / designed).toBeGreaterThanOrEqual(0.9);
        // Car park buildings and basements: garages with a way in; their entrances linked.
        const garages = facilities.filter((f) => f.kind === 'garage');
        const built = g.parking.flatMap((p) => p.structures ?? []).length;
        const basements = g.parking.filter((p) => p.form === 'underground').length;
        expect(garages.length).toBeGreaterThanOrEqual(built + basements);
        expect(garages.filter((f) => !f.connectors.length).map((f) => f.id)).toEqual([]);
        const entrances = g.parking.filter((p) => p.entrance).length;
        expect(diagnostics.filter((d) => d.code === 'osm_parking_entrance_linked').length).toBe(
          entrances,
        );
        // Kerb bands: their streets carry roadside parking.
        if (g.parking.some((p) => p.form === 'on-street'))
          expect(facilities.some((f) => f.kind === 'roadside')).toBe(true);
        console.log(
          `${_name}, seed ${seed}: lots ${lots.length}, bays laid out ${designed}, importer ${laid}; ` +
            `garages ${garages.length} (car park buildings ${built}, basements ${basements}); ` +
            `entrances ${entrances}; kerb bands ${g.parking.filter((p) => p.form === 'on-street').length}, ` +
            `roadside ${facilities.filter((f) => f.kind === 'roadside').length}`,
        );
      }
    } finally {
      restore();
    }
  },
  limit(240_000),
);

test.each(builtMorphologies().map((m) => m.id))(
  '%s: its parking share lies in its references’ range',
  (id) => {
    const target = targets[id as keyof typeof targets]['parking.areaShare'];
    const sizeM = manifest.areas.find((a) => a.morphology === id)!.sizeM;
    for (const seed of [1, 2]) {
      const g = generate({ morphology: id, seed, styleSeed: 1, sizeM });
      const half = g.options.sizeM / 2;
      const sw = planLonLat(g.country, { x: -half, y: -half });
      const ne = planLonLat(g.country, { x: half, y: half });
      const share = fingerprintXml(generatedXml(g), [sw.lon, sw.lat, ne.lon, ne.lat]).scalars[
        'parking.areaShare'
      ]!;
      expect(share, `seed ${seed}`).toBeGreaterThanOrEqual(target.lo);
      expect(share, `seed ${seed}`).toBeLessThanOrEqual(target.hi);
    }
  },
  limit(120_000),
);
