// Prototype (not for main): whom the page credits, in its footer (dev/globe.html) and on the map
// (dev/globe/globe.ts).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('the credits', () => {
  const page = readFileSync('dev/globe.html', 'utf8').replace(/\s+/g, ' ');
  const map = readFileSync('dev/globe/globe.ts', 'utf8')
    .replace(/\s+/g, ' ')
    .replaceAll("' + '", '');

  it('link to the pages of the sources, in the footer and on the map', () => {
    for (const url of [
      'https://www.openstreetmap.org/copyright',
      'https://docs.overturemaps.org/attribution',
      'https://mapterhorn.com/attribution',
      'https://esa-worldcover.org',
    ])
      for (const text of [page, map]) expect(text).toContain(`href="${url}"`);
  });

  it('name ESA WorldCover in the words of its licence', () => {
    for (const text of [page, map]) {
      const said = text.replace(/<[^>]*>/g, '');
      expect(said).toContain(
        '© ESA WorldCover project 2020 / Contains modified Copernicus Sentinel data (2020) processed by ESA WorldCover consortium',
      );
    }
  });
});
