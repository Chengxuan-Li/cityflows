import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { BLOCKS_FROM } from '../../src/earth/page/handover';
import { COVER, mapStyle, TOWN_GROUND, townTint } from '../../src/earth/page/map-style';

const { layers, sources } = mapStyle();

it('gives no layer a colour both by zoom and by feature, which the map would fix tile by tile', () => {
  for (const { id, paint = {} } of layers)
    for (const [name, value] of Object.entries(paint).filter(([key]) => key.endsWith('-color'))) {
      const text = JSON.stringify(value);
      expect(text.includes('"zoom"') && text.includes('"get"'), `${id} ${name}`).toBe(false);
    }
});

it('has the town in the tone of its roofs from afar, and as the land when its blocks stand', () => {
  const [, , , , , at, tone, , near] = townTint(0x123456) as unknown[];
  expect([at, tone]).toEqual([BLOCKS_FROM, '#123456']);
  const land = layers.find(({ id }) => id === 'land')!.paint as { 'background-color': unknown[] };
  expect(near).toBe(land['background-color'].at(-1));
});

it('tints what is built up by two sources, both under woods and water', () => {
  const order = layers.map(({ id }) => id);
  for (const id of TOWN_GROUND) {
    expect(order.indexOf(id)).toBeGreaterThan(order.indexOf('land'));
    expect(order.indexOf(id)).toBeLessThan(order.indexOf('cover-wood'));
  }
  expect(sources[COVER.protocol]).toMatchObject({ tiles: ['cover://{z}/{x}/{y}'] });
});

it('draws from no source that the page does not credit, in the words its owners ask for', () => {
  const footer = /<footer class="credits">.*<\/footer>/s.exec(
    readFileSync('earth.html', 'utf8'),
  )![0];
  const says = footer.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ');
  const map = ['© OpenStreetMap contributors', '© OpenMapTiles', 'OpenFreeMap'];
  const credits: Record<string, string[]> = {
    world: map,
    openmaptiles: map,
    [COVER.protocol]: [
      'Overture Maps Foundation',
      '© ESA WorldCover project 2020 / Contains modified Copernicus Sentinel data (2020) processed by ESA WorldCover consortium',
    ],
    // Natural Earth, which is in the public domain.
    relief: [],
  };
  expect(Object.keys(credits).sort()).toEqual(Object.keys(sources).sort());
  for (const credit of Object.values(credits).flat()) expect(says).toContain(credit);
});
