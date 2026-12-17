import { expect, it } from 'vitest';
import { buildingHeightM, mappedHeightM, outbuildings } from './building-height';

it('stands outbuildings with no height or levels a storey high, the rest 10 m', () => {
  for (const sub of ['garage', 'garages', 'shed', 'carport', 'hut'])
    expect(buildingHeightM({ sub })).toBe(3);
  for (const sub of outbuildings) expect(buildingHeightM({ sub })).toBe(3);
  for (const sub of [undefined, 'yes', 'house', 'industrial', 'warehouse', 'roof', 'barn'])
    expect(buildingHeightM({ sub })).toBe(10);
});

it('keeps a mapped height or levels on any building', () => {
  expect(buildingHeightM({ sub: 'shed', heightM: 4.5 })).toBe(4.5);
  expect(buildingHeightM({ sub: 'garage', levels: 2 })).toBe(6);
  expect(buildingHeightM({ sub: 'garages', heightM: 2.4, levels: 3 })).toBe(2.4);
  expect(buildingHeightM({ sub: 'shed', levels: 0 })).toBe(0);
  expect(buildingHeightM({ sub: 'house', levels: 4 })).toBe(12);
  expect(buildingHeightM({ sub: 'industrial', heightM: 14 })).toBe(14);
  expect(mappedHeightM({ sub: 'shed' })).toBeUndefined();
  expect(mappedHeightM({ levels: 2 })).toBe(6);
});
