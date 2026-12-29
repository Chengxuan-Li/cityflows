// Prototype (not for main): whom the page credits: in its footer (dev/globe.html), on either side of the
// page, and nowhere else.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('the credits', () => {
  const page = readFileSync('dev/globe.html', 'utf8').replace(/\s+/g, ' ');
  const footer = /<footer id="credit">.*<\/footer>/.exec(page)![0];

  it('link to the pages of the sources, and to that of the map', () => {
    for (const url of [
      'https://www.openstreetmap.org/copyright',
      'https://docs.overturemaps.org/attribution',
      'https://mapterhorn.com/attribution',
      'https://esa-worldcover.org',
      'https://maplibre.org/',
    ])
      expect(footer.split(`href="${url}"`)).toHaveLength(2);
  });

  it('name ESA WorldCover in the words of its licence', () => {
    expect(footer.replace(/<[^>]*>/g, '')).toContain(
      '© ESA WorldCover project 2020 / Contains modified Copernicus Sentinel data (2020) processed by ESA WorldCover consortium',
    );
  });

  it('are not said a second time by the map, which would lie under them', () => {
    const map = readFileSync('dev/globe/globe.ts', 'utf8');
    expect(map).toContain('attributionControl: false');
    expect(map).not.toContain('href=');
  });

  it('name the map only where it is shown', () => {
    const css = readFileSync('dev/globe/globe.css', 'utf8').replace(/\s+/g, ' ');
    expect(footer).toMatch(/<span id="map-credit">[^<]*<a href="https:\/\/maplibre.org\/"/);
    expect(css).toMatch(/body\[data-mode='view'\] #map-credit[^{]*\{ display: none; \}/);
  });
});
