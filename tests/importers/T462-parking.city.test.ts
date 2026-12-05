import { expect, test } from 'vitest';
import { placesReading, readGenerated } from '../../bench/gc-probe';
import { planCity, type CityOptions } from '../../src/citygen/land-use';
import { limit } from '../timeouts';

// TASK-462: parking of generated cities, from the unchanged importer: hidden garages for every
// place, no kerb bays on arterials, one surface lot with an aisle a shop block.

const options: CityOptions = { pattern: 'organic', seed: 4, blocks: 8 };

test(
  "T462 every place's parking holds its residents and jobs",
  () => {
    const { city } = readGenerated(options);
    const facilities = Object.values(city.parking ?? {});
    for (const place of Object.values(city.places)) {
      if (place.kind === 'gateway' || !(place.population || place.jobs)) continue;
      const spaces = facilities
        .filter((f) => f.placeId === place.id)
        .reduce((sum, f) => sum + f.capacity, 0);
      expect(spaces, place.id).toBeGreaterThanOrEqual(Math.max(place.population, place.jobs));
    }
  },
  limit(120_000),
);

test(
  'T462 arterials have no kerb bays, side streets do; one lot with an aisle a shop block',
  () => {
    const { city, compiled } = readGenerated(options);
    const read = placesReading(city, compiled, options);
    expect(read.kerbBaysByClass.secondary ?? 0).toBe(0);
    expect(read.kerbBaysByClass.tertiary ?? 0).toBe(0);
    expect(read.kerbBaysByClass.residential).toBeGreaterThan(500);
    const shops = planCity(options).blocks.filter((b) => b.zone === 'retail');
    expect(shops.length).toBeGreaterThan(0);
    expect(read.lots).toMatchObject({ count: shops.length, withAisles: shops.length });
    for (const lot of Object.values(city.parking!).filter((f) => f.kind === 'lot')) {
      expect(lot.capacity, lot.id).toBeGreaterThan(10);
      // The importer gives a mapped lot a parking place of its own, as in every imported city.
      expect(city.places[lot.placeId!]!.kind, lot.id).toBe('parking');
      for (const aisle of lot.aisles!) expect(city.roads[aisle]!.roadClass).toBe('service');
    }
  },
  limit(120_000),
);
