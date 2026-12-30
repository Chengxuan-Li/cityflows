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
