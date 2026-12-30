import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mean } from '../../src/earth/build/mix';
import { onTheGround } from '../../src/earth/page/far-look';
import { BLOCKS_FROM } from '../../src/earth/page/handover';
import {
  COVER,
  mapStyle,
  TOWN_GROUND,
  TOWNS_GROUND,
  townTints,
} from '../../src/earth/page/map-style';
import { TOWN_STEPS } from '../../src/earth/tiles/coarse-form';
import { landCoverOf, landCoverTypes } from '../../src/render/land-cover';

const { layers, sources } = mapStyle();

it('gives no layer a colour both by zoom and by feature, which the map would fix tile by tile', () => {
  for (const { id, paint = {} } of layers)
    for (const [name, value] of Object.entries(paint).filter(([key]) => key.endsWith('-color'))) {
      const text = JSON.stringify(value);
      expect(text.includes('"zoom"') && text.includes('"get"'), `${id} ${name}`).toBe(false);
    }
});

/** The colour a layer ends in near the ground. */
const near = (id: string) => {
  const { paint } = layers.find((layer) => layer.id === id)!;
  const colour = Object.entries(paint!).find(([key]) => key.endsWith('-color'))![1] as unknown[];
  return parseInt((colour.at(-1) as string).slice(1), 16);
};
const channels = (hex: number) => [hex >> 16, (hex >> 8) & 255, hex & 255];

it('has the ground in the colours that the app has for each kind of it', () => {
  const model = (...keys: string[]) =>
    onTheGround(mean(...keys.map((key) => [landCoverTypes[key]!.model, 1] as const)));
  // A field without a crop takes one of several looks, by its place.
  const fields = Array.from({ length: 4000 }, (_, i) => {
    const rings = [
      [
        { x: i * 13.7, y: i * 7.1 },
        { x: 1, y: 2 },
        { x: 3, y: 4 },
      ],
    ];
    const { type } = landCoverOf({ class: 'landuse', sub: 'farmland', rings })!;
    return [type.model, 1] as const;
  });
  const app: Record<string, number> = {
    'cover-field': onTheGround(mean(...fields)),
    'cover-vines': model('vineyard'),
    'cover-orchard': model('orchard'),
    'cover-grass': model('grass'),
    'cover-meadow': model('meadow', 'grassland'),
    'cover-scrub': model('scrub'),
    'cover-sand': model('sand'),
    'cover-rock': model('rock'),
  };
  for (const [id, colour] of Object.entries(app))
    channels(near(id)).forEach((c, i) =>
      expect(Math.abs(c - channels(colour)[i]!), id).toBeLessThan(4),
    );
});

it('has the town in the tone of its roofs from afar, and as gardens, paving or land when its blocks stand', () => {
  const tints = townTints(false, 0x123456);
  expect(Object.keys(tints)).toEqual([...TOWN_GROUND]);
  for (const [id, tint] of Object.entries(tints)) {
    const stops = tint as unknown[];
    expect(stops.slice(5, 7)).toEqual([BLOCKS_FROM, '#123456']);
    expect(parseInt((stops.at(-1) as string).slice(1), 16)).toBe(near(id));
  }
  // What goes by itself further in is the land by then.
  expect(near('town-cover')).toBe(near('land'));
  // Gardens lie in the shadows of their houses.
  expect(channels(near('town'))[1]).toBeLessThan(channels(near('land'))[1]!);
});

it('tints what is built up by two sources, both under woods and water', () => {
  const order = layers.map(({ id }) => id);
  for (const id of TOWN_GROUND) {
    expect(order.indexOf(id)).toBeGreaterThan(order.indexOf('land'));
    expect(order.indexOf(id)).toBeLessThan(order.indexOf('cover-wood'));
  }
  expect(sources[COVER.protocol]).toMatchObject({ tiles: ['cover://{z}/{x}/{y}'] });
});

describe('with an archive of towns', () => {
  const own = mapStyle(true);
  const only = own.layers.filter(({ id }) => !layers.some((layer) => layer.id === id));
  it('has two layers and a source more, and nothing else is another', () => {
    expect(only.map(({ id }) => id)).toEqual([...TOWNS_GROUND]);
    expect(own.layers.filter((layer) => !only.includes(layer))).toEqual(layers);
    expect(own.sources).toEqual({ ...sources, towns: own.sources.towns });
  });
  it('has them go without a step: to nothing where they end', () => {
    const tints = townTints(true, 0x123456, 0x654321);
    const ground = tints[TOWNS_GROUND[0] as keyof typeof tints] as unknown[];
    expect(ground.slice(-2)).toEqual([only[0]!.maxzoom, 'rgba(18,52,86, 0)']);
    expect(ground).toContain('#123456');
    const flat = tints[TOWNS_GROUND[1] as keyof typeof tints] as unknown[];
    expect(flat.at(-1)).toBe('#654321');
    // They come in the tone of the ground they come over.
    expect(flat.slice(3, 5)).toEqual([11, ground[8]]);
  });
  it('has its areas, which lie in each other, together as strong as they are to be', () => {
    const opacity = (only[0]!.paint as { 'fill-opacity': unknown[] })['fill-opacity'];
    let open = 1;
    TOWN_STEPS.forEach(({ tint }, i) => {
      expect(opacity[2 + 2 * i]).toBe(i + 1);
      open *= 1 - (opacity[3 + 2 * i] as number);
      expect(1 - open).toBeCloseTo(tint);
    });
  });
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
