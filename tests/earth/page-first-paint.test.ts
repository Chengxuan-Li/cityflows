import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readAddress, writeAddress } from '../../src/earth/page/address';

const page = readFileSync(new URL('../../earth.html', import.meta.url), 'utf8');
/** The script in the page itself, which runs before anything is painted. */
const script = /<script>([\s\S]*?)<\/script>/.exec(page)![1]!;
/** What the page's body says of itself after that script. */
function opens(hash: string) {
  const body = { dataset: { at: 'globe' } as Record<string, string> };
  new Function('document', 'location', script)({ body }, { hash });
  return body.dataset;
}

describe('the first paint of the page', () => {
  it('runs that script before the start panel is there', () => {
    expect(page.indexOf('<script>')).toBeLessThan(page.indexOf('<h1>'));
  });

  it('is the place of a link, and says that its map loads', () => {
    for (const hash of [
      '#at=41.6500,-2.9000,12.6,0,0',
      '#at=41.6500,-2.9000,12.6,0,0&scene=app',
      '#terrain=1&at=41.6500,-2.9000,14,-20,60&name=Soria',
      '#at=41.65%2C-2.9%2C13%2C0%2C0',
      writeAddress({
        view: { lat: 47.99, lon: 7.85, zoom: 15.7, bearing: -20, pitch: 60 },
        place: { name: 'Freiburg' },
      }),
    ]) {
      expect(readAddress(hash)).toBeDefined();
      expect(opens(hash)).toEqual({ at: 'town', land: '', loading: '' });
    }
  });

  it('is the land of a link from further out, without the headline', () => {
    expect(opens('#at=41.65,-2.9,8,0,0')).toEqual({ at: 'globe', land: '', loading: '' });
  });

  it('is the globe with the start panel where the address names no place', () => {
    for (const hash of [
      '',
      '#',
      '#scene=app',
      '#at=41.65,-2.9',
      '#at=a,b,c,d,e',
      '#at=28,12,1.9,0,0',
    ])
      expect(opens(hash)).toEqual({ at: 'globe' });
  });
});
