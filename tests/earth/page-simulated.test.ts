import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { simulated, simulatedAt, simulationLink } from '../../src/earth/page/simulated';
import { realPlaces } from '../../src/ui/real-places';

describe('the link to a simulated city', () => {
  it.each(simulated)('$city is a bundled city and stands where that is', ({ city, lat, lon }) => {
    expect(realPlaces.map(({ id }) => id)).toContain(city);
    const { geo } = (
      JSON.parse(readFileSync(`fixtures/projects/${city}.cityflows.json`, 'utf8')) as {
        city: { geo: { origin: object; bbox: [number, number, number, number] } };
      }
    ).city;
    expect({ lat, lon }).toEqual(geo.origin);
    const [west, south, east, north] = geo.bbox;
    for (const corner of [
      { lon: west, lat: south },
      { lon: east, lat: south },
      { lon: west, lat: north },
      { lon: east, lat: north },
    ])
      expect(simulatedAt(corner)?.city).toBe(city);
  });

  it('shows over Freiburg, by position alone, and nowhere else', () => {
    // Where the place search puts Freiburg im Breisgau.
    expect(simulatedAt({ lat: 47.9959, lon: 7.85222 })?.city).toBe('freiburg');
    const elsewhere = {
      gundelfingen: { lat: 48.0415, lon: 7.8657 },
      'Freiburg im Uechtland': { lat: 46.8024, lon: 7.1513 },
      Munich: { lat: 48.1374, lon: 11.5755 },
      'the other side of the globe': { lat: -47.9952, lon: -172.1541 },
    };
    for (const [name, at] of Object.entries(elsewhere))
      expect(simulatedAt(at), name).toBeUndefined();
  });

  it.each(['/cityflows/', '/cityflows/preview/'])('opens the app under %s', (path) => {
    const { href } = new URL(
      simulationLink('freiburg'),
      `https://example.org${path}earth.html#at=1`,
    );
    expect(href).toBe(`https://example.org${path}?city=freiburg`);
  });
});

describe('the home page', () => {
  it.each(['/cityflows/', '/cityflows/preview/'])('links Earth once, found under %s', (path) => {
    const links = readFileSync('index.html', 'utf8').match(/href="[^"]*earth[^"]*"/g);
    expect(links).toEqual(['href="./earth.html"']);
    expect(existsSync('earth.html')).toBe(true);
    const { pathname } = new URL('./earth.html', `https://example.org${path}`);
    expect(pathname).toBe(`${path}earth.html`);
  });
});
