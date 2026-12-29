// Prototype (not for main): the numbers of the page's address (dev/globe/address.ts).
import { describe, expect, it } from 'vitest';
import { numberOf } from '../../dev/globe/address';

describe('a number of the address', () => {
  const read = (query: string, whole?: boolean) =>
    numberOf(new URLSearchParams(query), 'workers', 3, [1, 8], whole);

  it('is held between its least and its most', () => {
    expect(
      ['workers=2', 'workers=0', 'workers=-1', 'workers=1e9', 'workers=Infinity'].map((query) =>
        read(query),
      ),
    ).toEqual([2, 1, 1, 8, 8]);
    expect(read('workers=2.6')).toBe(2.6);
    expect(read('workers=2.6', true)).toBe(3);
  });

  it('is the usual one where there is none', () => {
    for (const query of ['', 'workers=', 'workers=%20', 'workers=four', 'cells=9'])
      expect(read(query)).toBe(3);
  });
});
