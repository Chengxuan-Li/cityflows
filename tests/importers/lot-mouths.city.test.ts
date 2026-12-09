import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { importOsmCached } from '../../bench/city-cache';
import { limit } from '../timeouts';

// TASK-432: a lot join also moves the cuts of the roads beyond the ones it splits. Lot 179543774's
// entry at the end of a road one join further was left past that lane's new end, and the lot was
// dropped from the city.
test(
  'York keeps the lot beside a joined aisle',
  async () => {
    const polygon = (await openBundled('york')).city.geo!.boundary!;
    const imported = importOsmCached(readFileSync('fixtures/osm/york-walls-v11.osm', 'utf8'), {
      importerVersion: '1',
      polygon,
      terrain: false,
    });
    if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics));
    expect(imported.diagnostics.filter((d) => d.code === 'parking_dropped')).toEqual([]);
    const lots = Object.values(imported.city.parking!);
    expect(lots.some((lot) => lot.provenance.osmIds?.includes(179543774))).toBe(true);
    // Importing York took 61 s on CI on 2026-12-09, against the 60 s default: allow 180 s.
  },
  limit(180_000),
);
