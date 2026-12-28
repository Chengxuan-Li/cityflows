import { expect, test } from 'vitest';
import { importOsm } from '../../src/importers/osm';
import { fixture } from './fixtures';

test('the last compile of an import can be left out, and is on by default', () => {
  const { xml, options } = fixture('downtown');
  const usual = importOsm(xml, options);
  expect(importOsm(xml, { ...options, finalCompile: true })).toEqual(usual);
  const without = importOsm(xml, { ...options, finalCompile: false });
  if (!usual.ok || !without.ok) throw new Error('the fixture does not import');
  for (const part of ['roads', 'nodes', 'parking', 'places', 'context'] as const) {
    expect(Object.keys(usual.city[part] ?? {}), part).not.toHaveLength(0);
    expect(without.city[part], part).toEqual(usual.city[part]);
  }
});
