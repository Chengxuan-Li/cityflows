import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { importOsm } from '../../src/importers/osm';

// Boxes cut from the bundled extracts, on which the import threw. Munich: a place's way out is
// moved in a city whose gateways come after its last car park entry. The others: the box leaves
// 8 and 9 cm of a road.
test.each<[string, [number, number, number, number]]>([
  ['munich-donnersberger', [11.525, 48.1393333, 11.5316667, 48.1436667]],
  ['philadelphia-center-city', [-75.1754723, 39.9584765, -75.1623821, 39.9677346]],
  ['zurich-airport', [8.5704074, 47.4618188, 8.618243, 47.5177869]],
])('a small box of %s imports', (name, bbox) => {
  const result = importOsm(readFileSync(`fixtures/osm/${name}.osm`, 'utf8'), {
    importerVersion: 'test',
    bbox,
  });
  expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  expect(result.ok).toBe(true);
});
